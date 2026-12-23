#include "cardhome.h"

#include "fghmi.h"
#include "growui.h"
#include "icons.h"
#include "grow.h"

namespace fg {

  int16_t drawLarge(int16_t x, int16_t y, const char* value, const char* unit) {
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

  void formatCompact(char* buf, size_t size, float value, int precision, const char* unit) {
    formatNumber(buf, size, value, precision);
    const size_t length = strlen(buf);
    snprintf(buf + length, size - length, "%s", unit);
  }

  void CardHome::draw() {
    Card left[MAX_CARDS], right[MAX_CARDS];
    const int8_t lefts = leftCards(left), rights = rightCards(right);
    // A card can go while it is shown (the last task done): the next one in.
    if(pos < -lefts) pos = -lefts;
    if(pos > rights) pos = rights;
    if(pos == 0) {
      drawHome();
      drawFooter(lefts > 0, rights > 0);
      return;
    }
    drawCard(pos < 0 ? left[-pos - 1] : right[pos - 1]);
    drawArrows(pos > -lefts, pos < rights, 56, SSD1306_WHITE);
  }

  void CardHome::drawArrows(bool left, bool right, int16_t y, uint16_t color) {
    auto& display = UserInterface::display;
    display.setTextSize(1);
    display.setTextColor(color);
    if(left) {
      display.setCursor(1, y);
      display.write(0x11);
    }
    if(right) {
      display.setCursor(SCREEN_WIDTH - 7, y);
      display.write(0x10);
    }
    display.setTextColor(SSD1306_WHITE);
  }

  // A lit "Wartung · n Min" bar while maintenance runs, else the way to the menu.
  void CardHome::drawFooter(bool left, bool right) {
    auto& display = UserInterface::display;
    char value[16], line[24];
    display.setTextSize(1);
    const unsigned int maintenance = maintenanceMinutesLeft();
    if(maintenance) {
      formatWithUnit(value, sizeof(value), maintenance, 0, "min");
      snprintf(line, sizeof(line), tr(Text::MAINTENANCE_LEFT), value);
      // 19 characters leave room for the arrows at the edges.
      if(strlen(line) > 19) {
        snprintf(line, sizeof(line), tr(Text::MAINTENANCE_LEFT_SHORT), value);
      }
      display.fillRect(0, 54, SCREEN_WIDTH, 10, SSD1306_WHITE);
      display.setTextColor(SSD1306_BLACK);
      printCentered(line, 55);
      drawArrows(left, right, 55, SSD1306_BLACK);
    }
    else {
      display.setTextColor(SSD1306_WHITE);
      drawHint(tr(Text::HINT_PRESS_MENU), 56);
      drawArrows(left, right, 56, SSD1306_WHITE);
    }
  }

  void CardHome::drawCard(Card shown) {
    auto& display = UserInterface::display;
    char value[24], line[32];
    display.setTextColor(SSD1306_WHITE);
    switch(shown) {
      case Card::MAINTENANCE: {
        const unsigned int left = maintenanceMinutesLeft();
        MaintenanceSheet::drawBody(left, left, false);
        drawHint(tr(Text::HINT_PRESS_CHANGE), 56);
        return;
      }
      case Card::DAY:
      case Card::NIGHT: {
        const bool day = shown == Card::DAY;
        drawHeader(tr(day ? Text::DAY : Text::NIGHT));
        // The targets large, as Home shows the readings.
        int16_t x = 0;
        if(dayNightTemperature()) {
          const float temperature = targetTemperature(day);
          formatNumber(value, sizeof(value), temperature, degreesPrecision(temperature));
          x = drawLarge(0, 17, value, L_deg "C") + 6;
        }
        if(dayNightHumidity()) {
          formatNumber(value, sizeof(value), targetHumidity(day), 0);
          drawLarge(x > 74 ? x : (x ? 74 : 0), 17, value, "%");
        }
        display.setTextSize(1);
        if(isDay() == day) {
          printCentered(tr(Text::IN_FORCE_NOW), 40);
        }
        drawHint(tr(Text::HINT_PRESS_CHANGE), 56);
        return;
      }
      case Card::LIGHT: {
        drawHeader(tr(Text::LIGHT));
        formatLightTimes(value, sizeof(value));
        display.setTextSize(strlen(value) * 12 <= SCREEN_WIDTH ? 2 : 1);
        printCentered(value, 17);
        display.setTextSize(1);
        const float output = lightOutput();
        if(output > 0) formatWithUnit(value, sizeof(value), output, 0, "%");
        else snprintf(value, sizeof(value), "%s", tr(Text::OFF));
        snprintf(line, sizeof(line), tr(Text::NOW_VALUE), value);
        printCentered(line, 40);
        drawHint(tr(Text::HINT_PRESS_CHANGE), 56);
        return;
      }
      case Card::TASKS: drawTasksCard(); return;
      case Card::ENTRY: drawEntryCard(); return;
      case Card::GROW: drawGrowCard(); return;
    }
  }

  // Left of Home the climate.
  uint8_t CardHome::leftCards(Card* list) {
    uint8_t count = 0;
    if(dayNightTemperature() || dayNightHumidity()) {
      list[count++] = Card::DAY;
      list[count++] = Card::NIGHT;
    }
    if(hasLight()) {
      list[count++] = Card::LIGHT;
    }
    return count;
  }

  // Right of Home maintenance, always one turn away, then the grow's daily
  // jobs while the cloud pushes one.
  uint8_t CardHome::rightCards(Card* list) {
    uint8_t count = 0;
    list[count++] = Card::MAINTENANCE;
    if(grow::available()) {
      const grow::State state = grow::snapshot();
      if(state.task_count > 0) list[count++] = Card::TASKS;
      list[count++] = Card::ENTRY;
      if(state.has_grow) list[count++] = Card::GROW;
    }
    return count;
  }

  // A row with Home in the middle that ends on both sides - nothing wraps around.
  void CardHome::prev() {
    Card list[MAX_CARDS];
    if(pos > -(int8_t)leftCards(list)) pos--;
  }

  void CardHome::next() {
    Card list[MAX_CARDS];
    if(pos < (int8_t)rightCards(list)) pos++;
  }

  void CardHome::enter() {
    Card left[MAX_CARDS], right[MAX_CARDS];
    const int8_t lefts = leftCards(left), rights = rightCards(right);
    // As draw() does: a card that went meanwhile leaves the next one in.
    if(pos < -lefts) pos = -lefts;
    if(pos > rights) pos = rights;
    if(pos == 0) {
      // On "zurück": a second press goes home again, so presses alone never
      // reach an action in the menu.
      openMenu();
      return;
    }
    const Card chosen = pos < 0 ? left[-pos - 1] : right[pos - 1];
    // Each screen closes onto Home, not its card: a button that presses
    // itself would otherwise repeat the card's action for good after one
    // turn. Every action needs a turn of its own.
    pos = 0;
    switch(chosen) {
      case Card::MAINTENANCE: openMaintenance(); break;
      case Card::DAY: openDayNight(true); break;
      case Card::NIGHT: openDayNight(false); break;
      case Card::LIGHT: openLightTimes(); break;
      case Card::TASKS: showTasks(ui); break;
      case Card::ENTRY: showEntries(ui); break;
      case Card::GROW: showGrowCard(ui); break;
    }
  }

  // Back home from a card; on Home itself nothing, as the device may press its own button.
  void CardHome::hold() {
    pos = 0;
  }

}
