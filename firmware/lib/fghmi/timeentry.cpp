#include "timeentry.h"
#include <cstdio>

namespace fg {

  TimeEntry::TimeEntry(std::string name, uint32_t value, std::function<void(std::uint32_t)> callback) : initial(value % 86400), name(name), callback(callback) {
    hours = initial / 3600;
    minutes = (initial % 3600) / 60;
  }

  void TimeEntry::draw() {
    auto& display = UserInterface::display;
    drawHeader(name.c_str());

    char part[4];
    display.setTextSize(2);
    // "06:00" is 60 px wide at size 2; centred it starts at x = 34.
    snprintf(part, sizeof(part), "%02d", hours);
    display.setTextColor(stage == 0 ? SSD1306_BLACK : SSD1306_WHITE, stage == 0 ? SSD1306_WHITE : SSD1306_BLACK);
    display.setCursor(34, 16);
    display.write(part);
    display.setTextColor(SSD1306_WHITE, SSD1306_BLACK);
    display.write(":");
    snprintf(part, sizeof(part), "%02d", minutes);
    display.setTextColor(stage == 1 ? SSD1306_BLACK : SSD1306_WHITE, stage == 1 ? SSD1306_WHITE : SSD1306_BLACK);
    display.write(part);
    display.setTextColor(SSD1306_WHITE);

    char was[8], line[32];
    snprintf(was, sizeof(was), "%02u:%02u", (unsigned)(initial / 3600), (unsigned)(initial % 3600 / 60));
    snprintf(line, sizeof(line), tr(Text::WAS_VALUE), was);
    display.setTextSize(1);
    printCentered(line, 37);

    drawHint(tr(stage == 0 ? Text::HINT_PRESS_NEXT : Text::HINT_PRESS_SAVE), 47);
    drawHint(tr(stage == 0 ? Text::HINT_HOLD_CANCEL : Text::HINT_HOLD_BACK), 56);
  }

  // Both wrap around, so 23 is one step from 00.
  void TimeEntry::prev() {
    if(stage == 0) {
      hours = (hours + 23) % 24;
    }
    else {
      minutes = (minutes + 59) % 60;
    }
    changed = true;
  }

  void TimeEntry::next() {
    if(stage == 0) {
      hours = (hours + 1) % 24;
    }
    else {
      minutes = (minutes + 1) % 60;
    }
    changed = true;
  }

  void TimeEntry::enter() {
    if(stage == 0) {
      stage++;
    }
    else {
      callback(hours * 3600 + minutes * 60);
    }
  }

  void TimeEntry::hold() {
    if(stage == 0) {
      requestBack();
    }
    else {
      stage = 0;
    }
  }

}
