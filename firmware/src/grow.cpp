#include "grow.h"

#include <freertos/FreeRTOS.h>
#include <string.h>
#include <time.h>

#include "fridgecloud.h"
#include "lang.h"

namespace grow {

  namespace {
    portMUX_TYPE g_lock = portMUX_INITIALIZER_UNLOCKED;
    State g_state;

    char g_queue[QUEUE_LEN][LINE_LEN];
    uint8_t g_queue_head = 0;   // the oldest waiting line
    uint8_t g_queue_count = 0;

    uint32_t g_boot = 0;        // a random word per boot: with g_seq it makes a line unique
    uint32_t g_seq = 0;

    // A clock that reads before this was never set (2024-01-01).
    constexpr time_t CLOCK_SET_AFTER = 1704067200;

    // The log queue is shared with the boot's hardware-info burst and every
    // diary message; an entry only joins it while at least half of it is free,
    // so the queue's silent drop past its limit never meets a grower's entry.
    size_t freeLogSlotsNeeded() { return fg::Fridgecloud::logQueueCapacity() / 2; }

    // Litres as the wire writes them, without printf's float formatting
    // (docs/knowledge/firmware.md, "The knob and the loop task"): "1.5", "12".
    void formatLitres(char* buf, size_t size, float litres) {
      if(!(litres > 0) || litres > 999) {
        snprintf(buf, size, "0");
        return;
      }
      const unsigned tenths = (unsigned)(litres * 10 + 0.5f);
      if(tenths % 10) {
        snprintf(buf, size, "%u.%u", tenths / 10, tenths % 10);
      }
      else {
        snprintf(buf, size, "%u", tenths / 10);
      }
    }

    void copyField(char* dst, size_t size, const char* src) {
      toDisplay(dst, size, src ? src : "");
    }

    Queued enqueue(const char* what, const char* args) {
      const time_t now = time(nullptr);
      if(now < CLOCK_SET_AFTER) {
        return Queued::NO_CLOCK;
      }
      // The counter and the revision are taken under the lock, the line is written outside it: interrupts stay off
      // on this core only as long as the copy takes.
      const uint32_t fresh_boot = esp_random() | 1;
      uint32_t boot, seq, rev;
      taskENTER_CRITICAL(&g_lock);
      const bool full = g_queue_count >= QUEUE_LEN;
      if(g_boot == 0) {
        g_boot = fresh_boot;
      }
      boot = g_boot;
      seq = full ? 0 : ++g_seq;
      rev = g_state.rev;
      taskEXIT_CRITICAL(&g_lock);
      if(full) {
        return Queued::FULL;
      }

      char line[LINE_LEN];
      snprintf(line, sizeof(line), "act:%08lx.%lu,%lu,%lu,%s%s%s", (unsigned long)boot, (unsigned long)seq,
        (unsigned long)now, (unsigned long)rev, what, args[0] ? "," : "", args);

      Queued result = Queued::OK;
      taskENTER_CRITICAL(&g_lock);
      if(g_queue_count >= QUEUE_LEN) {
        result = Queued::FULL;
      }
      else {
        memcpy(g_queue[(g_queue_head + g_queue_count) % QUEUE_LEN], line, sizeof(line));
        g_queue_count++;
      }
      taskEXIT_CRITICAL(&g_lock);
      return result;
    }
  }

  void toDisplay(char* dst, size_t size, const char* utf8) {
    if(size == 0) {
      return;
    }
    size_t out = 0;
    const uint8_t* s = reinterpret_cast<const uint8_t*>(utf8);
    while(*s && out + 1 < size) {
      uint32_t cp;
      if(*s < 0x80) {
        cp = *s++;
      }
      else if((*s & 0xE0) == 0xC0 && (s[1] & 0xC0) == 0x80) {
        cp = ((s[0] & 0x1F) << 6) | (s[1] & 0x3F);
        s += 2;
      }
      else if((*s & 0xF0) == 0xE0 && (s[1] & 0xC0) == 0x80 && (s[2] & 0xC0) == 0x80) {
        cp = ((s[0] & 0x0F) << 12) | ((s[1] & 0x3F) << 6) | (s[2] & 0x3F);
        s += 3;
      }
      else {
        // A four-byte sequence or a broken one: skip its bytes, draw one '?'.
        s++;
        while((*s & 0xC0) == 0x80) {
          s++;
        }
        cp = '?';
      }
      char c;
      switch(cp) {
        case 0xE4: c = '\x84'; break;  // ä
        case 0xF6: c = '\x94'; break;  // ö
        case 0xFC: c = '\x81'; break;  // ü
        case 0xC4: c = '\x8E'; break;  // Ä
        case 0xD6: c = '\x99'; break;  // Ö
        case 0xDC: c = '\x9A'; break;  // Ü
        case 0xDF: c = '\xE1'; break;  // ß
        case 0xE1: c = '\xA0'; break;  // á
        case 0xE9: c = '\x82'; break;  // é
        case 0xED: c = '\xA1'; break;  // í
        case 0xF3: c = '\xA2'; break;  // ó
        case 0xFA: c = '\xA3'; break;  // ú
        case 0xF1: c = '\xA4'; break;  // ñ
        case 0xD1: c = '\xA5'; break;  // Ñ
        case 0xC9: c = '\x90'; break;  // É
        // The code page has no accented A, I, O and U.
        case 0xC1: c = 'A'; break;
        case 0xCD: c = 'I'; break;
        case 0xD3: c = 'O'; break;
        case 0xDA: c = 'U'; break;
        case 0xBF: c = '\xA8'; break;  // ¿
        case 0xA1: c = '\xAD'; break;  // ¡
        case 0xB0: c = '\xF8'; break;  // °
        case 0xB7: c = '\xFA'; break;  // ·
        default: c = (cp >= 0x20 && cp < 0x7F) ? (char)cp : '?';
      }
      dst[out++] = c;
    }
    dst[out] = 0;
  }

  bool handleCommand(const JsonDocument& command) {
    if(!(command["action"] == "grow")) {
      return false;
    }

    // Built aside and swapped in whole, so a screen never draws half a push.
    State next;

    // The device left its place, or its owner: nothing to show, as before the first push.
    if(command["none"] | false) {
      taskENTER_CRITICAL(&g_lock);
      g_state = next;
      taskEXIT_CRITICAL(&g_lock);
      return true;
    }

    next.received = true;
    next.rev = command["rev"] | 0u;
    next.offset_minutes = command["off"] | 0;
    const time_t now = time(nullptr);
    next.received_at = now >= CLOCK_SET_AFTER ? (uint32_t)now : 0;

    JsonVariantConst g = command["g"];
    if(g.is<JsonObjectConst>()) {
      next.has_grow = true;
      copyField(next.name, sizeof(next.name), g["n"] | "");
      next.day = g["d"] | 0;
      // -1 is a grow with no stage yet; stageName() has no name for 255.
      const int stage = g["s"] | -1;
      next.stage = stage < 0 || stage > 254 ? 0xFF : (uint8_t)stage;
      next.week = g["w"] | 0;
    }

    JsonArrayConst tasks = command["t"].as<JsonArrayConst>();
    for(JsonVariantConst t : tasks) {
      if(next.task_count >= MAX_TASKS) {
        break;
      }
      JsonArrayConst row = t.as<JsonArrayConst>();
      const char* handle = row[0] | "";
      const char* kind = row[1] | "c";
      if(!handle[0]) {
        continue;
      }
      Task& task = next.tasks[next.task_count++];
      strlcpy(task.handle, handle, sizeof(task.handle));
      switch(kind[0]) {
        case 'w': task.kind = TaskKind::WATER; break;
        case 'f': task.kind = TaskKind::FEED; break;
        case 'p': task.kind = TaskKind::PLAN; break;
        default: task.kind = TaskKind::CHORE;
      }
      copyField(task.label, sizeof(task.label), row[2] | "");
      task.litres = row[3] | 0.0f;
      task.overdue_days = row[4] | 0;
    }
    next.open_total = command["tn"] | (unsigned)next.task_count;
    if(next.open_total < next.task_count) {
      next.open_total = next.task_count;
    }

    taskENTER_CRITICAL(&g_lock);
    g_state = next;
    taskEXIT_CRITICAL(&g_lock);
    return true;
  }

  State snapshot() {
    taskENTER_CRITICAL(&g_lock);
    State copy = g_state;
    taskEXIT_CRITICAL(&g_lock);
    return copy;
  }

  bool available() {
    taskENTER_CRITICAL(&g_lock);
    const bool received = g_state.received;
    taskEXIT_CRITICAL(&g_lock);
    return received;
  }

  const char* stageName(uint8_t stage) {
    static const fg::Text STAGES[] = {
      fg::Text::STAGE_GERMINATION, fg::Text::STAGE_SEEDLING, fg::Text::STAGE_VEGETATIVE,
      fg::Text::STAGE_FLOWERING, fg::Text::STAGE_DRYING, fg::Text::STAGE_CURING,
    };
    if(stage >= sizeof(STAGES) / sizeof(STAGES[0])) {
      return "";
    }
    return fg::tr(STAGES[stage]);
  }

  Queued queueEntry(Quick kind, float value) {
    char args[16];
    switch(kind) {
      case Quick::WATER:
        formatLitres(args, sizeof(args), value);
        return enqueue("water", args);
      case Quick::FEED:
        formatLitres(args, sizeof(args), value);
        return enqueue("feed", args);
      case Quick::TRAINING:
        snprintf(args, sizeof(args), "%u", (unsigned)value);
        return enqueue("training", args);
      case Quick::NOTE:
        snprintf(args, sizeof(args), "%u", (unsigned)value);
        return enqueue("note", args);
    }
    return Queued::FULL;
  }

  Queued queueDone(const char* handle, float litres) {
    char args[24];
    char amount[12];
    formatLitres(amount, sizeof(amount), litres);
    if(litres > 0) {
      snprintf(args, sizeof(args), "%.3s,%s", handle, amount);
    }
    else {
      snprintf(args, sizeof(args), "%.3s", handle);
    }
    const Queued result = enqueue("done", args);
    if(result == Queued::OK) {
      // Out of the list at once; the next push says what is open now.
      taskENTER_CRITICAL(&g_lock);
      for(uint8_t i = 0; i < g_state.task_count; ++i) {
        if(strncmp(g_state.tasks[i].handle, handle, sizeof(g_state.tasks[i].handle)) == 0) {
          for(uint8_t j = i + 1; j < g_state.task_count; ++j) {
            g_state.tasks[j - 1] = g_state.tasks[j];
          }
          g_state.task_count--;
          if(g_state.open_total > 0) {
            g_state.open_total--;
          }
          break;
        }
      }
      taskEXIT_CRITICAL(&g_lock);
    }
    return result;
  }

  uint8_t pending() {
    taskENTER_CRITICAL(&g_lock);
    const uint8_t count = g_queue_count;
    taskEXIT_CRITICAL(&g_lock);
    return count;
  }

  void loop(fg::Fridgecloud& cloud) {
    while(cloud.isConnected()
        && cloud.logQueueSize() + freeLogSlotsNeeded() <= fg::Fridgecloud::logQueueCapacity()) {
      char line[LINE_LEN];
      taskENTER_CRITICAL(&g_lock);
      const bool any = g_queue_count > 0;
      if(any) {
        memcpy(line, g_queue[g_queue_head], LINE_LEN);
        g_queue_head = (g_queue_head + 1) % QUEUE_LEN;
        g_queue_count--;
      }
      taskEXIT_CRITICAL(&g_lock);
      if(!any) {
        return;
      }
      cloud.log(line, 0);
    }
  }
}
