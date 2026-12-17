#include "dashboard.h"
#include "fridge.h"
#include "floatinput.h"
#include "icons.h"
#include "grow.h"
#include "growui.h"
#include "maintenancesheet.h"

namespace fg {

  Dashboard::Dashboard(FridgeController* fridge, UserInterface* ui) : fridge(*fridge), ui(ui) {}

  // A large value with its unit in small type at its top right; returns where it ends.
  static int16_t drawLarge(int16_t x, int16_t y, const char* value, const char* unit) {
    auto& display = UserInterface::display;
    display.setTextSize(2);
    display.setCursor(x, y);
    display.write(value);
    x += strlen(value) * 12 + 1;
    display.setTextSize(1);
    display.setCursor(x, y);
    display.write(unit);
    return x + strlen(unit) * 6;
  }

  // Without the space formatWithUnit puts before the unit: the small lines
  // have two columns of 12 characters at most ("Ziel 24,5°C", "CO2 1200ppm").
  static void formatCompact(char* buf, size_t size, float value, int precision, const char* unit) {
    formatNumber(buf, size, value, precision);
    const size_t length = strlen(buf);
    snprintf(buf + length, size - length, "%s", unit);
  }

  void Dashboard::draw() {
    // The card's own state, so the keeper may run this too.
    if(card >= 0 && millis() - card_touched_ms > CARD_SHOWN_MS) {
      card = -1;
    }
    Card list[MAX_CARDS];
    const uint8_t count = cards(list);
    if(card >= count) card = count - 1;
    if(card >= 0) {
      drawCard(list[card]);
    }
    else {
      drawHome();
    }
  }

  void Dashboard::drawHome() {
    auto& display = UserInterface::display;
    const auto& state = fridge.state;
    const auto& settings = fridge.settings;
    // While a grow stands in the place, Home says where it is: "Tag 29 · Blüte".
    char title[32];
    drawHeader(growTitle(title, sizeof(title)) ? title : tr(Text::FRIDGE));
    display.setTextColor(SSD1306_WHITE);

    char value[16], line[24];
    formatNumber(value, sizeof(value), state.temperature, 1);
    const int16_t end = drawLarge(0, 13, value, L_deg "C");
    formatNumber(value, sizeof(value), state.humidity, 0);
    const int16_t humidity_x = end + 6 > 74 ? end + 6 : 74;
    drawLarge(humidity_x, 13, value, "%");

    display.setTextSize(1);
    if(settings.workmode == FridgeControllerSettings::MODE_OFF) {
      display.setCursor(0, 32);
      display.write(tr(Text::REGULATION_OFF));
    }
    else {
      // The targets in force now, sunrise and sunset ramps included.
      const float temperature = state.target_temperature;
      formatCompact(value, sizeof(value), temperature, roundf(temperature) == temperature ? 0 : 1, L_deg "C");
      snprintf(line, sizeof(line), tr(Text::TARGET_VALUE), value);
      display.setCursor(0, 32);
      display.write(line);
      if(fridge.modeUsesHumidity()) {
        formatCompact(value, sizeof(value), state.target_humidity, 0, "%");
        snprintf(line, sizeof(line), tr(Text::TARGET_VALUE), value);
        display.setCursor(humidity_x, 32);
        display.write(line);
      }
    }

    if(fridge.sensors_valid) {
      formatCompact(value, sizeof(value), state.co2, 0, "ppm");
    }
    else {
      snprintf(value, sizeof(value), "--");
    }
    snprintf(line, sizeof(line), "CO2 %s", value);
    display.setCursor(0, 43);
    display.write(line);

    display.drawBitmap(humidity_x, 43, state.is_day ? ICON8_SUN.bits : ICON8_MOON.bits, 8, 8, SSD1306_WHITE);
    if(state.out_light > 0) {
      formatCompact(value, sizeof(value), state.out_light, 0, "%");
    }
    else {
      snprintf(value, sizeof(value), "%s", tr(Text::OFF));
    }
    display.setCursor(humidity_x + 11, 43);
    display.write(value);

    const unsigned int maintenance = fridge.maintenanceMinutesLeft();
    if(maintenance) {
      formatWithUnit(value, sizeof(value), maintenance, 0, "min");
      snprintf(line, sizeof(line), tr(Text::MAINTENANCE_LEFT), value);
      if(strlen(line) > 21) {
        snprintf(line, sizeof(line), tr(Text::MAINTENANCE_LEFT_SHORT), value);
      }
      display.fillRect(0, 54, SCREEN_WIDTH, 10, SSD1306_WHITE);
      display.setTextColor(SSD1306_BLACK);
      printCentered(line, 55);
      display.setTextColor(SSD1306_WHITE);
    }
    else {
      // The arrows at the edges say that turning brings more.
      drawHint(tr(Text::HINT_PRESS_MENU), 56);
      display.setCursor(0, 56);
      display.write(0x11);
      display.setCursor(SCREEN_WIDTH - 6, 56);
      display.write(0x10);
    }
  }

  void Dashboard::drawCard(Card shown) {
    auto& display = UserInterface::display;
    char value[24], line[32];
    display.setTextColor(SSD1306_WHITE);
    switch(shown) {
      case Card::MAINTENANCE: {
        // The maintenance sheet without the turn for the length: the card
        // starts the default window or ends the running one.
        const unsigned int left = fridge.maintenanceMinutesLeft();
        card_said_running = left > 0;
        drawHeader(tr(left ? Text::MAINTENANCE_RUNNING : Text::MAINTENANCE_MODE));
        formatWithUnit(value, sizeof(value), left ? left : MaintenanceSheet::DEFAULT_MINUTES, 0, "min");
        display.setTextSize(2);
        printCentered(value, 15);
        display.setTextSize(1);
        printCentered(tr(Text::MAINTENANCE_PAUSES_1), 34);
        printCentered(tr(left ? Text::MAINTENANCE_PAUSED_2 : Text::MAINTENANCE_PAUSES_2), 43);
        drawHint(tr(left ? Text::HINT_PRESS_END : Text::HINT_PRESS_START), 56);
        return;
      }
      case Card::DAY:
      case Card::NIGHT: {
        const bool day = shown == Card::DAY;
        drawHeader(tr(day ? Text::DAY : Text::NIGHT));
        // The targets large, as Home shows the readings; formatDayNight's choice of what the mode regulates.
        int16_t x = 0;
        if(fridge.modeUsesLight()) {
          formatNumber(value, sizeof(value), fridge.targetTemperature(day), 0);
          x = drawLarge(0, 17, value, L_deg "C") + 6;
        }
        if(fridge.modeUsesHumidity()) {
          formatNumber(value, sizeof(value), fridge.targetHumidity(day), 0);
          drawLarge(x > 74 ? x : (x ? 74 : 0), 17, value, "%");
        }
        display.setTextSize(1);
        if(fridge.state.is_day == day) {
          printCentered(tr(Text::IN_FORCE_NOW), 40);
        }
        drawHint(tr(Text::HINT_PRESS_CHANGE), 56);
        return;
      }
      case Card::LIGHT: {
        drawHeader(tr(Text::LIGHT));
        fridge.formatLightTimes(value, sizeof(value));
        display.setTextSize(strlen(value) * 12 <= SCREEN_WIDTH ? 2 : 1);
        printCentered(value, 17);
        display.setTextSize(1);
        if(fridge.state.out_light > 0) formatWithUnit(value, sizeof(value), fridge.state.out_light, 0, "%");
        else snprintf(value, sizeof(value), "%s", tr(Text::OFF));
        snprintf(line, sizeof(line), tr(Text::NOW_VALUE), value);
        printCentered(line, 40);
        drawHint(tr(Text::HINT_PRESS_CHANGE), 56);
        return;
      }
      case Card::TASKS: {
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
        return;
      }
      case Card::ENTRY:
        drawHeader(tr(Text::LOG_ENTRY));
        display.setTextSize(1);
        snprintf(line, sizeof(line), "%s " L_dot " %s", tr(Text::WATERED), tr(Text::FED));
        printCentered(line, 20);
        snprintf(line, sizeof(line), "%s " L_dot " %s", tr(Text::TRAINING), tr(Text::NOTE));
        printCentered(line, 32);
        drawHint(tr(Text::HINT_PRESS_OPEN), 56);
        return;
      case Card::GROW: {
        const grow::State state = grow::snapshot();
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
        return;
      }
    }
  }

  uint8_t Dashboard::cards(Card* list) const {
    uint8_t count = 0;
    // The daily jobs first while a grow is pushed: one turn to what is due.
    if(grow::available()) {
      const grow::State state = grow::snapshot();
      if(state.task_count > 0) list[count++] = Card::TASKS;
      list[count++] = Card::ENTRY;
      if(state.has_grow) list[count++] = Card::GROW;
    }
    list[count++] = Card::MAINTENANCE;
    if(fridge.modeHasDayNight()) {
      list[count++] = Card::DAY;
      list[count++] = Card::NIGHT;
    }
    if(fridge.modeUsesLight()) {
      list[count++] = Card::LIGHT;
    }
    return count;
  }

  // Home and the cards make a ring: turning either way from Home reaches a
  // card, and on past the end is Home again.
  void Dashboard::prev() {
    Card list[MAX_CARDS];
    const uint8_t count = cards(list);
    card = card < 0 ? count - 1 : card - 1;
    card_touched_ms = millis();
  }

  void Dashboard::next() {
    Card list[MAX_CARDS];
    const uint8_t count = cards(list);
    card = card >= count - 1 ? -1 : card + 1;
    card_touched_ms = millis();
  }

  void Dashboard::enter() {
    Card list[MAX_CARDS];
    const uint8_t count = cards(list);
    const int8_t chosen = card < count ? card : -1;
    card = -1;
    if(chosen < 0) {
      // On "zurück": a second press goes home again, so presses alone never
      // reach an action in the menu.
      fridge.buildSettingsMenu(ui)->select(0);
      return;
    }
    switch(list[chosen]) {
      case Card::MAINTENANCE:
        // What the card said, not what holds at the press: a window that ran
        // out just before "Drücken: beenden" is not started again.
        if(card_said_running) {
          if(fridge.maintenanceMinutesLeft() > 0) fridge.setMaintenance(0);
        }
        else {
          fridge.setMaintenance(MaintenanceSheet::DEFAULT_MINUTES);
        }
        break;
      case Card::DAY: fridge.editDayNight(ui, true); break;
      case Card::NIGHT: fridge.editDayNight(ui, false); break;
      case Card::LIGHT: fridge.editLightTimes(ui); break;
      case Card::TASKS: showTasks(ui); break;
      case Card::ENTRY: showEntries(ui); break;
      case Card::GROW: showGrowCard(ui); break;
    }
  }

  // Back home from a card; on Home itself nothing, as the device may press its own button.
  void Dashboard::hold() {
    card = -1;
  }

}
