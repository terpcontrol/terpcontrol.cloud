#include "maintenancesheet.h"
#include "floatinput.h"

namespace fg {

  MaintenanceSheet::MaintenanceSheet(UserInterface* ui, std::function<unsigned int()> minutes_left, std::function<void(unsigned int)> set_minutes)
    : ui(ui), minutes_left(minutes_left), set_minutes(set_minutes) {
    minutes = startingMinutes(minutes_left());
  }

  // The minutes left, as far as the knob reaches, else the default window.
  unsigned int MaintenanceSheet::startingMinutes(unsigned int left) {
    return left ? (left < MAX_MINUTES ? left : MAX_MINUTES) : DEFAULT_MINUTES;
  }

  void MaintenanceSheet::formatMinutes(char* buf, size_t size, unsigned int minutes) {
    if(minutes) formatWithUnit(buf, size, minutes, 0, "min");
    else snprintf(buf, size, "%s", tr(Text::OFF));
  }

  void MaintenanceSheet::drawBody(unsigned int left, unsigned int shown, bool highlighted) {
    auto& display = UserInterface::display;
    drawHeader(tr(left ? Text::MAINTENANCE_RUNNING : Text::MAINTENANCE_MODE));

    char buf[16];
    formatMinutes(buf, sizeof(buf), shown);
    display.setTextSize(2);
    if(highlighted) {
      // Black on white: the figure the knob is setting.
      const int16_t width = strlen(buf) * 12 + 8;
      display.fillRect((SCREEN_WIDTH - width) / 2, 13, width, 19, SSD1306_WHITE);
      display.setTextColor(SSD1306_BLACK);
      printCentered(buf, 15);
      display.setTextColor(SSD1306_WHITE);
    }
    else {
      printCentered(buf, 15);
    }

    display.setTextSize(1);
    printCentered(tr(Text::MAINTENANCE_PAUSES_1), 34);
    printCentered(tr(left ? Text::MAINTENANCE_PAUSED_2 : Text::MAINTENANCE_PAUSES_2), 43);
  }

  void MaintenanceSheet::draw() {
    const unsigned int left = minutes_left();
    // Untouched, the figure follows the window - one the cloud starts or
    // ends meanwhile, and the minutes running down.
    if(!turned) minutes = startingMinutes(left);
    shown_running = left > 0;
    drawBody(left, minutes, true);
    Text hint;
    if(minutes == 0) hint = left ? Text::HINT_PRESS_END : Text::HINT_HOLD_CANCEL;
    // A press on a running window untouched changes nothing: say how to.
    else if(left) hint = turned ? Text::HINT_PRESS_SAVE : Text::HINT_TURN_CHANGE;
    else hint = Text::HINT_PRESS_START;
    drawHint(tr(hint), 56);
  }

  // Steps of five from wherever it stands: 22 goes to 20 or 25.
  void MaintenanceSheet::prev() {
    turned = true;
    if(minutes % STEP_MINUTES) minutes -= minutes % STEP_MINUTES;
    else if(minutes >= STEP_MINUTES) minutes -= STEP_MINUTES;
  }

  void MaintenanceSheet::next() {
    turned = true;
    minutes = minutes - minutes % STEP_MINUTES + STEP_MINUTES;
    if(minutes > MAX_MINUTES) minutes = MAX_MINUTES;
  }

  // Back to where it was opened from, which shows the new state at once: the
  // Home its maintenance bar, the menu the row's value. A message with
  // a timeout would have to close itself from draw(), which the busyui keeper
  // also calls.
  void MaintenanceSheet::enter() {
    const unsigned int left = minutes_left();
    if(minutes == 0) {
      if(left > 0) set_minutes(0);
    }
    // A running window untouched stays as it is; a press without a turn starts
    // the default one where none was shown running.
    else if(turned || !shown_running) {
      set_minutes(minutes);
    }
    ui->pop();
  }

  void MaintenanceSheet::hold() {
    requestBack();
  }

}
