#include "growui.h"

#include <time.h>

#include "devicetime.h"
#include "grow.h"
#include "icons.h"

namespace fg {

  namespace {

    // The amounts entered last, offered first the next time (RAM only).
    float g_last_water = 1.0f;
    float g_last_feed = 1.0f;

    constexpr uint32_t TOAST_MS = 2000;

    /** Says for two seconds what became of an entry, then goes by itself;
     *  a press or a long press closes it at once. */
    class Toast: public MenuItem {
      std::string title;
      std::string text;
      uint32_t shown_at = 0;
    public:
      Toast(std::string title, std::string text) : title(title), text(text) {}

      void draw() override {
        auto& display = UserInterface::display;
        drawHeader(title.c_str());
        display.setTextSize(1);
        display.setTextColor(SSD1306_WHITE);
        printCentered(text.c_str(), 30);
        // Asked, not popped: draw() may run on the busyui keeper, and the
        // loop pops a screen only while it is still on top.
        const uint32_t now = millis();
        if(shown_at == 0) shown_at = now;
        else if(now - shown_at >= TOAST_MS) requestBack();
      }
      void prev() override {}
      void next() override {}
      void enter() override { requestBack(); }
      void hold() override { requestBack(); }
    };

    /** One task without an amount: its label, when it was due, press = done. */
    class ConfirmSheet: public MenuItem {
      std::string label;
      std::string due;
      std::function<void()> done;
    public:
      ConfirmSheet(std::string label, std::string due, std::function<void()> done)
        : label(label), due(due), done(done) {}

      void draw() override {
        auto& display = UserInterface::display;
        drawHeader(tr(Text::TASKS));
        display.setTextSize(1);
        display.setTextColor(SSD1306_WHITE);
        printCentered(label.c_str(), 18);
        printCentered(due.c_str(), 30);
        drawHint(tr(Text::HINT_PRESS_DONE), 47);
        drawHint(tr(Text::HINT_HOLD_CANCEL), 56);
      }
      void prev() override {}
      void next() override {}
      void enter() override { done(); }
      void hold() override { requestBack(); }
      bool collapsible() const override { return true; }
    };

    /** The overview: day, stage and week large, what is open, and from when
     *  the push is while the cloud is away. */
    class GrowCard: public MenuItem {
    public:
      void draw() override {
        auto& display = UserInterface::display;
        const grow::State state = grow::snapshot();
        char line[32];
        display.setTextColor(SSD1306_WHITE);

        if(!state.has_grow) {
          drawHeader(tr(Text::GROW));
          display.setTextSize(1);
          printCentered(tr(Text::NO_GROW), 26);
          drawHint(tr(Text::HINT_HOLD_BACK), 56);
          return;
        }

        drawHeader(state.name);
        snprintf(line, sizeof(line), tr(Text::GROW_DAY), (unsigned)state.day);
        display.setTextSize(2);
        printCentered(line, 14);
        display.setTextSize(1);
        const char* stage = grow::stageName(state.stage);
        if(stage[0]) {
          if(state.week > 0) snprintf(line, sizeof(line), tr(Text::GROW_STAGE_WEEK), stage, (unsigned)state.week);
          else snprintf(line, sizeof(line), "%s", stage);
          printCentered(line, 33);
        }

        const uint8_t waiting = grow::pending();
        char open[20];
        tasksRowValue(open, sizeof(open));
        if(waiting) {
          char queued[16];
          snprintf(queued, sizeof(queued), tr(Text::PENDING_N), (unsigned)waiting);
          // "Nichts offen · 8 warten" is wider than the display: what waits is the news then.
          if(state.open_total) snprintf(line, sizeof(line), "%s " L_dot " %s", open, queued);
          else snprintf(line, sizeof(line), "%s", queued);
        }
        else if(state.open_total) {
          snprintf(line, sizeof(line), "%s %s", tr(Text::TASKS), open);
        }
        else {
          snprintf(line, sizeof(line), "%s", open);
        }
        printCentered(line, 44);

        const bool online = UserInterface::status_provider
          && (UserInterface::status_provider() & STATUS_CLOUD);
        if(!online && state.received_at) {
          // From when the push is, on the owner's wall clock.
          const uint32_t local = state.received_at + state.offset_minutes * 60;
          char time_of_day[8];
          formatTimeOfDay(time_of_day, sizeof(time_of_day), local % 86400);
          snprintf(line, sizeof(line), tr(Text::AS_OF), time_of_day);
          drawHint(line, 56);
        }
        else {
          drawHint(tr(Text::HINT_HOLD_BACK), 56);
        }
      }
      void prev() override {}
      void next() override {}
      void enter() override { requestBack(); }
      void hold() override { requestBack(); }
      bool collapsible() const override { return true; }
    };

    const char* queuedText(grow::Queued result, Text ok) {
      switch(result) {
        case grow::Queued::NO_CLOCK: return tr(Text::CLOCK_MISSING);
        case grow::Queued::FULL: return tr(Text::QUEUE_FULL);
        case grow::Queued::OK:
        default: {
          const bool online = UserInterface::status_provider
            && (UserInterface::status_provider() & STATUS_CLOUD);
          return online ? tr(ok) : tr(Text::QUEUED);
        }
      }
    }

    void formatLitres(char* buf, size_t size, float litres) {
      formatWithUnit(buf, size, litres, roundf(litres) == litres ? 0 : 1, tr(Text::UNIT_LITRES));
    }

    void formatDue(char* buf, size_t size, int16_t overdue_days) {
      if(overdue_days <= 0) snprintf(buf, size, "%s", tr(Text::DUE_TODAY));
      else snprintf(buf, size, tr(Text::OVERDUE_DAYS), (unsigned)overdue_days);
    }

    // After a tick the list is built again from what is left, under the toast.
    void afterDone(UserInterface* ui, const char* label, grow::Queued result) {
      ui->pop();   // the amount or the confirmation
      ui->pop();   // the list as it was
      showTasks(ui);
      ui->push<Toast>(std::string(label), std::string(queuedText(result, Text::TASK_DONE)));
    }

    void amountEntry(UserInterface* ui, Text title, grow::Quick kind, float* last) {
      auto input = ui->push<FloatInput>(tr(title), *last, "", 0.5f, 50.0f, 0.5f, 1, [ui, title, kind, last](float litres) {
        *last = litres;
        const grow::Queued result = grow::queueEntry(kind, litres);
        char shown[32], amount[12];
        formatLitres(amount, sizeof(amount), litres);
        snprintf(shown, sizeof(shown), "%s " L_dot " %s", tr(title), amount);
        ui->pop();
        ui->push<Toast>(std::string(shown), std::string(queuedText(result, Text::LOGGED)));
      });
      input->setFormat([](float value, char* buf, size_t size) { formatLitres(buf, size, value); });
      input->setPressHint(Text::HINT_PRESS_LOG);
      input->setNote("");
    }

    void cannedEntry(UserInterface* ui, Text title, grow::Quick kind, Text first) {
      std::vector<std::string> options;
      for(int i = 0; i < 4; ++i) {
        options.push_back(tr(static_cast<Text>(static_cast<uint16_t>(first) + i)));
      }
      auto picker = ui->push<SelectInput>(tr(title), 0, options, [ui, title, kind, first](uint32_t chosen) {
        const grow::Queued result = grow::queueEntry(kind, chosen + 1);
        char shown[32];
        snprintf(shown, sizeof(shown), "%s", tr(static_cast<Text>(static_cast<uint16_t>(first) + chosen)));
        ui->pop();
        ui->push<Toast>(std::string(shown), std::string(queuedText(result, Text::LOGGED)));
      });
      picker->markCurrent(false);
    }
  }

  bool growTitle(char* buf, size_t size) {
    const grow::State state = grow::snapshot();
    if(!state.has_grow) {
      return false;
    }
    char day[12];
    snprintf(day, sizeof(day), tr(Text::GROW_DAY), (unsigned)state.day);
    const char* stage = grow::stageName(state.stage);
    if(stage[0]) snprintf(buf, size, "%s " L_dot " %s", day, stage);
    else snprintf(buf, size, "%s", day);
    return true;
  }

  void growRowValue(char* buf, size_t size) {
    const grow::State state = grow::snapshot();
    if(state.has_grow) snprintf(buf, size, tr(Text::GROW_DAY), (unsigned)state.day);
    else snprintf(buf, size, "%s", tr(Text::NO_GROW_SHORT));
  }

  void tasksRowValue(char* buf, size_t size) {
    const grow::State state = grow::snapshot();
    if(state.open_total) snprintf(buf, size, tr(Text::TASKS_OPEN), (unsigned)state.open_total);
    else snprintf(buf, size, "%s", tr(Text::NO_TASKS));
  }

  void addGrowRow(SelectMenu* menu, UserInterface* ui) {
    if(!grow::available()) {
      return;
    }
    menu->addOption(tr(Text::GROW), ICON8_LEAF, [ui]() {
      showGrowMenu(ui);
    }, [](char* buf, size_t size) { growRowValue(buf, size); });
  }

  void drawTasksCard() {
    auto& display = UserInterface::display;
    char value[24];
    display.setTextColor(SSD1306_WHITE);
    drawHeader(tr(Text::TASKS));
    tasksRowValue(value, sizeof(value));
    display.setTextSize(strlen(value) * 12 <= SCREEN_WIDTH ? 2 : 1);
    printCentered(value, 17);
    display.setTextSize(1);
    const grow::State state = grow::snapshot();
    if(state.task_count > 0) {
      printCentered(state.tasks[0].label, 40);
    }
    drawHint(tr(Text::HINT_PRESS_OPEN), 56);
  }

  void drawEntryCard() {
    auto& display = UserInterface::display;
    char line[32];
    display.setTextColor(SSD1306_WHITE);
    drawHeader(tr(Text::LOG_ENTRY));
    display.setTextSize(1);
    snprintf(line, sizeof(line), "%s " L_dot " %s", tr(Text::WATERED), tr(Text::FED));
    printCentered(line, 20);
    snprintf(line, sizeof(line), "%s " L_dot " %s", tr(Text::TRAINING), tr(Text::NOTE));
    printCentered(line, 32);
    drawHint(tr(Text::HINT_PRESS_OPEN), 56);
  }

  void drawGrowCard() {
    auto& display = UserInterface::display;
    char line[32];
    const grow::State state = grow::snapshot();
    display.setTextColor(SSD1306_WHITE);
    drawHeader(state.name);
    snprintf(line, sizeof(line), tr(Text::GROW_DAY), (unsigned)state.day);
    display.setTextSize(2);
    printCentered(line, 17);
    display.setTextSize(1);
    const char* stage = grow::stageName(state.stage);
    if(stage[0]) {
      if(state.week > 0) snprintf(line, sizeof(line), tr(Text::GROW_STAGE_WEEK), stage, (unsigned)state.week);
      else snprintf(line, sizeof(line), "%s", stage);
      printCentered(line, 40);
    }
    drawHint(tr(Text::HINT_PRESS_OPEN), 56);
  }

  uint8_t GrowCards::cards(Card* list) const {
    uint8_t count = 0;
    if(grow::available()) {
      const grow::State state = grow::snapshot();
      if(state.task_count > 0) list[count++] = Card::TASKS;
      list[count++] = Card::ENTRY;
      if(state.has_grow) list[count++] = Card::GROW;
    }
    return count;
  }

  bool GrowCards::draw() {
    Card list[MAX_CARDS];
    const int8_t count = cards(list);
    // A card can go while it is shown (the last task done): the next one in.
    if(pos > count) pos = count;
    if(pos == 0) {
      return false;
    }
    switch(list[pos - 1]) {
      case Card::TASKS: drawTasksCard(); break;
      case Card::ENTRY: drawEntryCard(); break;
      case Card::GROW: drawGrowCard(); break;
    }
    // Home is always to the left of a card; further cards perhaps to the right.
    auto& display = UserInterface::display;
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(1, 56);
    display.write(0x11);
    if(pos < count) {
      display.setCursor(SCREEN_WIDTH - 7, 56);
      display.write(0x10);
    }
    return true;
  }

  void GrowCards::drawHomeArrow() {
    Card list[MAX_CARDS];
    if(cards(list) == 0) {
      return;
    }
    auto& display = UserInterface::display;
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(SCREEN_WIDTH - 7, 56);
    display.write(0x10);
  }

  void GrowCards::prev() {
    if(pos > 0) pos--;
  }

  void GrowCards::next() {
    Card list[MAX_CARDS];
    if(pos < (int8_t)cards(list)) pos++;
  }

  bool GrowCards::enter(UserInterface* ui) {
    Card list[MAX_CARDS];
    const int8_t count = cards(list);
    if(pos > count) pos = count;
    if(pos == 0) {
      return false;
    }
    const Card chosen = list[pos - 1];
    // The screen closes onto Home, not its card: a button that presses itself
    // would otherwise repeat the card's action for good after one turn.
    pos = 0;
    switch(chosen) {
      case Card::TASKS: showTasks(ui); break;
      case Card::ENTRY: showEntries(ui); break;
      case Card::GROW: showGrowCard(ui); break;
    }
    return true;
  }

  void showGrowCard(UserInterface* ui) {
    ui->push<GrowCard>();
  }

  void showGrowMenu(UserInterface* ui) {
    auto menu = ui->push<SelectMenu>(tr(Text::GROW));
    menu->addBack(ui);
    menu->addOption(tr(Text::OVERVIEW), ICON8_LEAF, [ui]() { showGrowCard(ui); },
      [](char* buf, size_t size) { growRowValue(buf, size); });
    menu->addOption(tr(Text::TASKS), ICON8_CHECK, [ui]() { showTasks(ui); },
      [](char* buf, size_t size) { tasksRowValue(buf, size); });
    menu->addOption(tr(Text::LOG_ENTRY), ICON8_PEN, [ui]() { showEntries(ui); },
      [](char* buf, size_t size) {
        const uint8_t waiting = grow::pending();
        if(waiting) snprintf(buf, size, tr(Text::PENDING_N), (unsigned)waiting);
        else buf[0] = 0;
      });
  }

  void showTasks(UserInterface* ui) {
    const grow::State state = grow::snapshot();
    auto menu = ui->push<SelectMenu>(tr(Text::TASKS));
    menu->addBack(ui);
    if(state.task_count == 0) {
      menu->addOption(tr(Text::NO_TASKS), []() {});
    }
    for(uint8_t i = 0; i < state.task_count; ++i) {
      const grow::Task task = state.tasks[i];
      char due[12];
      formatDue(due, sizeof(due), task.overdue_days);
      const std::string due_text(due);
      menu->addOption(task.label, [ui, task, due_text]() {
        const std::string handle(task.handle);
        const std::string label(task.label);
        if(task.kind == grow::TaskKind::WATER || task.kind == grow::TaskKind::FEED) {
          float* last = task.kind == grow::TaskKind::WATER ? &g_last_water : &g_last_feed;
          const float amount = task.litres > 0 ? task.litres : *last;
          // A task may ask for more than a quick entry offers; the cloud takes up to 100 L.
          const float most = amount > 50.0f ? (amount < 100.0f ? amount : 100.0f) : 50.0f;
          auto input = ui->push<FloatInput>(label, amount, "", 0.5f, most, 0.5f, 1, [ui, handle, label, last](float litres) {
            *last = litres;
            afterDone(ui, label.c_str(), grow::queueDone(handle.c_str(), litres));
          });
          input->setFormat([](float value, char* buf, size_t size) { formatLitres(buf, size, value); });
          input->setPressHint(Text::HINT_PRESS_DONE);
          input->setNote(due_text);
        }
        else {
          ui->push<ConfirmSheet>(label, due_text, [ui, handle, label]() {
            afterDone(ui, label.c_str(), grow::queueDone(handle.c_str(), 0));
          });
        }
      }, [due_text](char* buf, size_t size) { snprintf(buf, size, "%s", due_text.c_str()); });
    }
    if(state.open_total > state.task_count) {
      char more[32];
      snprintf(more, sizeof(more), tr(Text::MORE_TASKS), (unsigned)(state.open_total - state.task_count));
      menu->addOption(more, []() {});
    }
  }

  void showEntries(UserInterface* ui) {
    auto menu = ui->push<SelectMenu>(tr(Text::LOG_ENTRY));
    menu->addBack(ui);
    menu->addOption(tr(Text::WATERED), ICON8_DROP, [ui]() {
      amountEntry(ui, Text::WATERED, grow::Quick::WATER, &g_last_water);
    });
    menu->addOption(tr(Text::FED), ICON8_LEAF, [ui]() {
      amountEntry(ui, Text::FED, grow::Quick::FEED, &g_last_feed);
    });
    menu->addOption(tr(Text::TRAINING), ICON8_CUT, [ui]() {
      cannedEntry(ui, Text::TRAINING, grow::Quick::TRAINING, Text::TRAINING_1);
    });
    menu->addOption(tr(Text::NOTE), ICON8_PEN, [ui]() {
      cannedEntry(ui, Text::NOTE, grow::Quick::NOTE, Text::NOTE_1);
    });
  }

}
