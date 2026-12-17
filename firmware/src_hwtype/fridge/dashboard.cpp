#include "dashboard.h"
#include "fridge.h"
#include "floatinput.h"
#include "icons.h"
#include "grow.h"
#include "growui.h"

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

    // The line's own state, so the keeper may run this too.
    if(quick >= 0 && millis() - quick_touched_ms > QUICK_SHOWN_MS) {
      quick = -1;
    }
    Quick entries[MAX_QUICK];
    const uint8_t count = quickEntries(entries);
    if(quick >= count) quick = count - 1;

    const unsigned int maintenance = fridge.maintenanceMinutesLeft();
    if(quick >= 0) {
      char shown[32];
      switch(entries[quick]) {
        case Quick::MAINTENANCE:
          if(maintenance) formatWithUnit(value, sizeof(value), maintenance, 0, "min");
          else snprintf(value, sizeof(value), "%s", tr(Text::OFF));
          snprintf(shown, sizeof(shown), "%s %s", tr(Text::MAINTENANCE_MODE), value);
          break;
        case Quick::DAY:
        case Quick::NIGHT: {
          char targets[24];
          const bool day = entries[quick] == Quick::DAY;
          fridge.formatDayNight(day, targets, sizeof(targets));
          snprintf(shown, sizeof(shown), "%s %s", tr(day ? Text::DAY : Text::NIGHT), targets);
          break;
        }
        case Quick::LIGHT: {
          char times[24];
          fridge.formatLightTimes(times, sizeof(times));
          snprintf(shown, sizeof(shown), "%s %s", tr(Text::LIGHT), times);
          break;
        }
        case Quick::TASKS:
          tasksRowValue(value, sizeof(value));
          snprintf(shown, sizeof(shown), "%s %s", tr(Text::TASKS), value);
          break;
        case Quick::ENTRY:
          snprintf(shown, sizeof(shown), "%s", tr(Text::LOG_ENTRY));
          break;
        case Quick::GROW: {
          char day[16];
          growRowValue(day, sizeof(day));
          snprintf(shown, sizeof(shown), "%s %s", tr(Text::GROW), day);
          break;
        }
        case Quick::MENU:
        default:
          snprintf(shown, sizeof(shown), "%s", tr(Text::MENU));
          break;
      }
      display.fillRect(0, 54, SCREEN_WIDTH, 10, SSD1306_WHITE);
      display.setTextColor(SSD1306_BLACK);
      // Arrows at the edges say there is more that way; the text between
      // them has 18 columns.
      if(quick > 0) {
        display.setCursor(1, 55);
        display.write(0x11);
      }
      if(quick < count - 1) {
        display.setCursor(SCREEN_WIDTH - 7, 55);
        display.write(0x10);
      }
      if(strlen(shown) > 18) shown[18] = 0;
      printCentered(shown, 55);
      display.setTextColor(SSD1306_WHITE);
    }
    else if(maintenance) {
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
      drawHint(tr(Text::HINT_HOLD_MAINTENANCE), 56);
    }
  }

  uint8_t Dashboard::quickEntries(Quick* entries) const {
    uint8_t count = 0;
    // The daily jobs first while a grow is pushed: one turn to what is due.
    if(grow::available()) {
      const grow::State state = grow::snapshot();
      if(state.task_count > 0) entries[count++] = Quick::TASKS;
      entries[count++] = Quick::ENTRY;
      if(state.has_grow) entries[count++] = Quick::GROW;
    }
    entries[count++] = Quick::MAINTENANCE;
    if(fridge.modeHasDayNight()) {
      entries[count++] = Quick::DAY;
      entries[count++] = Quick::NIGHT;
    }
    if(fridge.modeUsesLight()) {
      entries[count++] = Quick::LIGHT;
    }
    entries[count++] = Quick::MENU;
    return count;
  }

  // The first turn, either way, brings the line up on its first entry.
  void Dashboard::prev() {
    if(quick > 0) quick--;
    else quick = 0;
    quick_touched_ms = millis();
  }

  void Dashboard::next() {
    Quick entries[MAX_QUICK];
    const uint8_t count = quickEntries(entries);
    if(quick < 0) quick = 0;
    else if(quick < count - 1) quick++;
    quick_touched_ms = millis();
  }

  void Dashboard::enter() {
    Quick entries[MAX_QUICK];
    const uint8_t count = quickEntries(entries);
    const int8_t chosen = quick < count ? quick : -1;
    quick = -1;
    if(chosen < 0) {
      fridge.initSettingsMenu(ui);
      return;
    }
    switch(entries[chosen]) {
      case Quick::MAINTENANCE: fridge.showMaintenance(ui); break;
      case Quick::DAY: fridge.editDayNight(ui, true); break;
      case Quick::NIGHT: fridge.editDayNight(ui, false); break;
      case Quick::LIGHT: fridge.editLightTimes(ui); break;
      case Quick::TASKS: showTasks(ui); break;
      case Quick::ENTRY: showEntries(ui); break;
      case Quick::GROW: showGrowCard(ui); break;
      case Quick::MENU:
      default: fridge.initSettingsMenu(ui); break;
    }
  }

  void Dashboard::hold() {
    quick = -1;
    fridge.showMaintenance(ui);
  }

}
