#pragma once

#include "userinterface.h"

namespace fg {

  /** Maintenance on and off in one screen. While it runs the screen shows the
   *  minutes left and a press ends it; otherwise turning picks how long and a
   *  press starts it. The state is read live, so a window the cloud starts or
   *  ends while the screen is open shows at once. */
  class MaintenanceSheet: public MenuItem {
    UserInterface* ui;
    std::function<unsigned int()> minutes_left;
    std::function<void(unsigned int)> set_minutes;
    unsigned int minutes;
    bool shown_running = false;

  public:
    static constexpr unsigned int DEFAULT_MINUTES = 30;
    static constexpr unsigned int STEP_MINUTES = 5;
    static constexpr unsigned int MAX_MINUTES = 120;

    /** minutes_left: 0 while none runs. set_minutes(0) ends a running one. */
    MaintenanceSheet(UserInterface* ui, std::function<unsigned int()> minutes_left, std::function<void(unsigned int)> set_minutes);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    bool collapsible() const override { return true; }
  };

}
