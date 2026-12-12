// Only in development builds (FW_SERIAL_CONSOLE=1, firmware/dev-build.sh).
#ifdef SERIAL_CONSOLE

#include "serialconsole.h"

#include <Arduino.h>
#include <ctype.h>
#include <stdarg.h>
#include <string.h>

namespace fg {
  namespace console {

    enum Key : uint8_t { KEY_PREV, KEY_NEXT, KEY_ENTER, KEY_HOLD, KEY_WAKE };

    static constexpr size_t LINE_CAPACITY = 80;
    static constexpr size_t QUEUE_CAPACITY = 32;
    static constexpr size_t ID_CAPACITY = 16;
    // Bytes of payload per D line: 48 make 64 base64 characters.
    static constexpr size_t CHUNK = 48;
    // UI ticks to let pass after the last key before the screen is read: the
    // tick that takes a key draws the screen before acting on it, so the
    // screen the key led to is drawn one tick later. One more for good measure.
    static constexpr uint8_t SETTLE_TICKS = 2;

    static char line[LINE_CAPACITY];
    static size_t line_length = 0;
    static bool line_overflow = false;

    static uint8_t queue[QUEUE_CAPACITY];
    static size_t queue_head = 0;
    static size_t queue_count = 0;

    static bool screen_pending = false;
    static uint8_t settle_ticks = 0;
    static char screen_id[ID_CAPACITY];

    // One whole line per Serial.write, so a log line from another task cannot
    // land in the middle of it.
    static void reply(const char* format, ...) {
      char buffer[112];
      va_list args;
      va_start(args, format);
      int length = vsnprintf(buffer, sizeof(buffer) - 1, format, args);
      va_end(args);
      if(length < 0) {
        return;
      }
      if(length > (int)sizeof(buffer) - 2) {
        length = sizeof(buffer) - 2;
      }
      buffer[length++] = '\n';
      Serial.write(reinterpret_cast<const uint8_t*>(buffer), length);
    }

    static uint32_t crc32(uint32_t crc, const uint8_t* data, size_t length) {
      crc = ~crc;
      while(length--) {
        crc ^= *data++;
        for(int bit = 0; bit < 8; bit++) {
          crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
        }
      }
      return ~crc;
    }

    static size_t base64(const uint8_t* data, size_t length, char* out) {
      static const char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
      size_t o = 0;
      for(size_t i = 0; i < length; i += 3) {
        uint32_t v = uint32_t(data[i]) << 16;
        if(i + 1 < length) v |= uint32_t(data[i + 1]) << 8;
        if(i + 2 < length) v |= data[i + 2];
        out[o++] = table[(v >> 18) & 0x3F];
        out[o++] = table[(v >> 12) & 0x3F];
        out[o++] = i + 1 < length ? table[(v >> 6) & 0x3F] : '=';
        out[o++] = i + 2 < length ? table[v & 0x3F] : '=';
      }
      out[o] = 0;
      return o;
    }

    // Ids are copied into answers, so only what cannot break a line gets through.
    static bool validId(const char* id) {
      size_t length = strlen(id);
      if(length == 0 || length >= ID_CAPACITY) {
        return false;
      }
      for(size_t i = 0; i < length; i++) {
        char c = id[i];
        if(!isalnum((unsigned char)c) && c != '-' && c != '_') {
          return false;
        }
      }
      return true;
    }

    static bool enqueue(Key key) {
      if(queue_count >= QUEUE_CAPACITY) {
        return false;
      }
      queue[(queue_head + queue_count) % QUEUE_CAPACITY] = key;
      queue_count++;
      return true;
    }

    static void keyCommand(const char* id, char* keys) {
      // Check the whole line first, so a bad key queues nothing.
      size_t total = 0;
      char* save = nullptr;
      char copy[LINE_CAPACITY];
      strncpy(copy, keys ? keys : "", sizeof(copy) - 1);
      copy[sizeof(copy) - 1] = 0;
      for(char* token = strtok_r(copy, " ", &save); token; token = strtok_r(nullptr, " ", &save)) {
        if(!token[0] || !strchr("<>phw", token[0])) {
          reply("@@ERR %s unknown key %.8s", id, token);
          return;
        }
        long count = token[1] ? strtol(token + 1, nullptr, 10) : 1;
        if(count < 1 || count > (long)QUEUE_CAPACITY) {
          reply("@@ERR %s bad count %.8s", id, token);
          return;
        }
        total += count;
      }
      if(total == 0) {
        reply("@@ERR %s no keys", id);
        return;
      }
      if(queue_count + total > QUEUE_CAPACITY) {
        reply("@@ERR %s queue full", id);
        return;
      }

      save = nullptr;
      for(char* token = strtok_r(keys, " ", &save); token; token = strtok_r(nullptr, " ", &save)) {
        long count = token[1] ? strtol(token + 1, nullptr, 10) : 1;
        Key key = token[0] == '<' ? KEY_PREV
                : token[0] == '>' ? KEY_NEXT
                : token[0] == 'p' ? KEY_ENTER
                : token[0] == 'h' ? KEY_HOLD
                : KEY_WAKE;
        while(count--) {
          enqueue(key);
        }
      }
      reply("@@KEY %s ok %u", id, (unsigned)queue_count);
    }

    static void handleLine(char* text) {
      if(text[0] != '!') {
        return;
      }
      char* save = nullptr;
      char* command = strtok_r(text, " ", &save);
      char* id = strtok_r(nullptr, " ", &save);
      if(!id || !validId(id)) {
        reply("@@ERR - missing or bad id");
        return;
      }
      if(strcmp(command, "!dsp") == 0) {
        strcpy(screen_id, id);
        screen_pending = true;
      }
      else if(strcmp(command, "!key") == 0) {
        keyCommand(id, save);
      }
      else {
        reply("@@ERR %s unknown command", id);
      }
    }

    void readSerial() {
      while(Serial.available()) {
        int c = Serial.read();
        if(c < 0) {
          break;
        }
        if(c == '\n' || c == '\r') {
          if(line_length && !line_overflow) {
            line[line_length] = 0;
            handleLine(line);
          }
          line_length = 0;
          line_overflow = false;
          continue;
        }
        if(line_length == 0 && !line_overflow && c == 'r') {
          // What an 'r' has always done: restart. Firmware before the console
          // restarted on an 'r' anywhere, which is why no command has one.
          ESP.restart();
        }
        if(line_length < LINE_CAPACITY - 1) {
          line[line_length++] = (char)c;
        }
        else {
          line_overflow = true;
        }
      }
    }

    void beforeUiLoop(UserInterface& ui) {
      if(!queue_count) {
        return;
      }
      Key key = (Key)queue[queue_head];
      queue_head = (queue_head + 1) % QUEUE_CAPACITY;
      queue_count--;
      switch(key) {
        case KEY_PREV: ui.prev(); break;
        case KEY_NEXT: ui.next(); break;
        case KEY_ENTER: ui.enter(); break;
        case KEY_HOLD: ui.hold(); break;
        case KEY_WAKE: ui.wake(); break;
      }
      settle_ticks = SETTLE_TICKS;
    }

    void afterUiLoop(UserInterface& ui) {
      if(!screen_pending || queue_count) {
        return;
      }
      if(settle_ticks) {
        settle_ticks--;
        return;
      }
      screen_pending = false;

      auto& display = UserInterface::display;
      const uint8_t* framebuffer = display.getBuffer();
      const size_t framebuffer_length = SCREEN_WIDTH * SCREEN_HEIGHT / 8;
      const uint8_t* text = reinterpret_cast<const uint8_t*>(display.text());
      const size_t text_length = display.textLength();
      if(!framebuffer) {
        reply("@@ERR %s no framebuffer", screen_id);
        return;
      }

      uint32_t crc = crc32(crc32(0, framebuffer, framebuffer_length), text, text_length);
      reply("@@DSP %s B depth=%u asleep=%d fb=%u txt=%u crc=%08x", screen_id, (unsigned)ui.depth(),
            ui.isAsleep() ? 1 : 0, (unsigned)framebuffer_length, (unsigned)text_length, crc);

      const size_t total = framebuffer_length + text_length;
      uint8_t chunk[CHUNK];
      char encoded[CHUNK / 3 * 4 + 1];
      for(size_t offset = 0, index = 0; offset < total; offset += CHUNK, index++) {
        size_t length = total - offset < CHUNK ? total - offset : CHUNK;
        for(size_t i = 0; i < length; i++) {
          size_t at = offset + i;
          chunk[i] = at < framebuffer_length ? framebuffer[at] : text[at - framebuffer_length];
        }
        base64(chunk, length, encoded);
        reply("@@DSP %s D %u %s", screen_id, (unsigned)index, encoded);
      }
      reply("@@DSP %s E", screen_id);
    }
  }
}

#endif
