#pragma once

#include "userinterface.h"

namespace fg {

  /** Maintenance on and off in one screen, opened by a press on the Wartung
   *  card or menu row (Chris, 2026-12-17): the minutes stand highlighted at
   *  once - those left while a window runs, else the default - and turning
   *  sets them in steps of five, down to "aus". A press applies them: a window
   *  of that length from now, or at "aus" the end of the running one; a long
   *  press leaves without a change. The state is read live, so a window the
   *  cloud starts or ends while the screen is open shows in its title. */
  class MaintenanceSheet: public MenuItem {
    UserInterface* ui;
    std::function<unsigned int()> minutes_left;
    std::function<void(unsigned int)> set_minutes;
    unsigned int minutes;
    bool turned = false;
    // Whether the last frame showed a window running: a press decides by what
    // was seen, not by a window that ended or began in the same tick.
    bool shown_running = false;

  public:
    static constexpr unsigned int DEFAULT_MINUTES = 30;
    static constexpr unsigned int STEP_MINUTES = 5;
    static constexpr unsigned int MAX_MINUTES = 120;

    /** minutes_left: 0 while none runs. set_minutes(0) ends a running one. */
    MaintenanceSheet(UserInterface* ui, std::function<unsigned int()> minutes_left, std::function<void(unsigned int)> set_minutes);

    /** The figure the screen shows for a number of minutes: "30 min", or "aus" for 0. */
    static void formatMinutes(char* buf, size_t size, unsigned int minutes);
    static unsigned int startingMinutes(unsigned int left);

    /** The screen's look, shared with the fridge's Wartung card: the title,
     *  the minutes large - in a white box while they are being set - and the
     *  two lines saying what it pauses. */
    static void drawBody(unsigned int left, unsigned int shown, bool highlighted);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    bool collapsible() const override { return true; }
  };

}
