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
    Card left[MAX_CARDS], right[MAX_CARDS];
    const int8_t lefts = leftCards(left), rights = rightCards(right);
    // A card can go while it is shown (the last task done): the next one in.
    if(pos < -lefts) pos = -lefts;
    if(pos > rights) pos = rights;
    if(pos == 0) {
      drawHome();
      return;
    }
    drawCard(pos < 0 ? left[-pos - 1] : right[pos - 1]);
    drawArrows(pos > -lefts, pos < rights);
  }

  // The arrows at the bottom edges say which way a turn leads on.
  void Dashboard::drawArrows(bool left, bool right) {
    auto& display = UserInterface::display;
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    if(left) {
      display.setCursor(0, 56);
      display.write(0x11);
    }
    if(right) {
      display.setCursor(SCREEN_WIDTH - 6, 56);
      display.write(0x10);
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
      drawHint(tr(Text::HINT_PRESS_MENU), 56);
      Card list[MAX_CARDS];
      drawArrows(leftCards(list) > 0, rightCards(list) > 0);
    }
  }

  void Dashboard::drawCard(Card shown) {
    auto& display = UserInterface::display;
    char value[24], line[32];
    display.setTextColor(SSD1306_WHITE);
    switch(shown) {
      case Card::MAINTENANCE: {
        const unsigned int left = fridge.maintenanceMinutesLeft();
        MaintenanceSheet::drawBody(left, left, false);
        drawHint(tr(Text::HINT_PRESS_CHANGE), 56);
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

  // Left of Home the device: maintenance always one turn away, then the climate.
  uint8_t Dashboard::leftCards(Card* list) const {
    uint8_t count = 0;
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

  // Right of Home the grow's daily jobs, while the cloud pushes one.
  uint8_t Dashboard::rightCards(Card* list) const {
    uint8_t count = 0;
    if(grow::available()) {
      const grow::State state = grow::snapshot();
      if(state.task_count > 0) list[count++] = Card::TASKS;
      list[count++] = Card::ENTRY;
      if(state.has_grow) list[count++] = Card::GROW;
    }
    return count;
  }

  // A row with Home in the middle that ends on both sides - nothing wraps around.
  void Dashboard::prev() {
    Card list[MAX_CARDS];
    if(pos > -(int8_t)leftCards(list)) pos--;
  }

  void Dashboard::next() {
    Card list[MAX_CARDS];
    if(pos < (int8_t)rightCards(list)) pos++;
  }

  void Dashboard::enter() {
    Card left[MAX_CARDS], right[MAX_CARDS];
    const int8_t lefts = leftCards(left), rights = rightCards(right);
    if(pos == 0 || pos < -lefts || pos > rights) {
      // On "zurück": a second press goes home again, so presses alone never
      // reach an action in the menu.
      fridge.buildSettingsMenu(ui)->select(0);
      return;
    }
    // Each screen closes back onto its card, as a menu's onto its row.
    switch(pos < 0 ? left[-pos - 1] : right[pos - 1]) {
      case Card::MAINTENANCE: fridge.showMaintenance(ui); break;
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
    pos = 0;
  }

}
