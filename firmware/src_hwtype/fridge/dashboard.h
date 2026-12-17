#pragma once

#include "userinterface.h"

namespace fg {

  class FridgeController;

  /** Home: temperature and humidity large with their targets, CO2 and the
   *  light beneath, and at the bottom either the maintenance running or how
   *  to start it. Pressing opens the menu, holding the maintenance.
   *  Turning brings up a quick-access line at the bottom instead - Aufgaben,
   *  Eintragen and Grow while the cloud pushes a grow, then Wartung, Tag,
   *  Nacht, Licht, Menü, as far as the mode has them - and pressing then
   *  opens the one shown; untouched for a few seconds, the line goes again. */
  class Dashboard: public MenuItem {
    enum class Quick : uint8_t { TASKS, ENTRY, GROW, MAINTENANCE, DAY, NIGHT, LIGHT, MENU };
    static constexpr uint8_t MAX_QUICK = 8;
    static constexpr uint32_t QUICK_SHOWN_MS = 8000;

    FridgeController& fridge;
    UserInterface* ui;
    // -1 while the line is not shown.
    int8_t quick = -1;
    uint32_t quick_touched_ms = 0;

    uint8_t quickEntries(Quick* entries) const;

  public:
    // A pointer, not a reference: UserInterface::push copies its arguments.
    Dashboard(FridgeController* fridge, UserInterface* ui);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
  };

}
