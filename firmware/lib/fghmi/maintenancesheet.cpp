#include "maintenancesheet.h"
#include "floatinput.h"

namespace fg {

  MaintenanceSheet::MaintenanceSheet(UserInterface* ui, std::function<unsigned int()> minutes_left, std::function<void(unsigned int)> set_minutes)
    : ui(ui), minutes_left(minutes_left), set_minutes(set_minutes), minutes(DEFAULT_MINUTES) {}

  void MaintenanceSheet::draw() {
    auto& display = UserInterface::display;
    const unsigned int left = minutes_left();
    shown_running = left > 0;
    drawHeader(tr(left ? Text::MAINTENANCE_RUNNING : Text::MAINTENANCE_MODE));

    char buf[16];
    formatWithUnit(buf, sizeof(buf), left ? left : minutes, 0, "min");
    display.setTextSize(2);
    printCentered(buf, 15);

    display.setTextSize(1);
    printCentered(tr(Text::MAINTENANCE_PAUSES_1), 34);
    printCentered(tr(left ? Text::MAINTENANCE_PAUSED_2 : Text::MAINTENANCE_PAUSES_2), 43);
    drawHint(tr(left ? Text::HINT_PRESS_END : Text::HINT_PRESS_START), 56);
  }

  void MaintenanceSheet::prev() {
    if(!minutes_left() && minutes > STEP_MINUTES) {
      minutes -= STEP_MINUTES;
    }
  }

  void MaintenanceSheet::next() {
    if(!minutes_left() && minutes < MAX_MINUTES) {
      minutes += STEP_MINUTES;
    }
  }

  // Back to where it was opened from, which shows the new state at once: the
  // home screen its maintenance bar, the menu the row's value. A message with
  // a timeout would have to close itself from draw(), which the busyui keeper
  // also calls.
  void MaintenanceSheet::enter() {
    // What the screen said, not what holds at the press: a window that ran out
    // just before "Drücken: beenden" was pressed is not started again.
    if(shown_running) {
      if(minutes_left() > 0) set_minutes(0);
    }
    else {
      set_minutes(minutes);
    }
    ui->pop();
  }

  void MaintenanceSheet::hold() {
    requestBack();
  }

}
