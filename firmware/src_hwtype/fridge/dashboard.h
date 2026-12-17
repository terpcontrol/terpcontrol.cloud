#pragma once

#include "userinterface.h"

namespace fg {

  class FridgeController;

  /** Home: temperature and humidity large with their targets, CO2 and the
   *  light beneath, and at the bottom the maintenance running or the way to
   *  the menu.
   *
   *  Turning either way brings up full-screen cards, one per everyday job -
   *  Wartung, then Aufgaben, Eintragen and Grow while the cloud pushes a grow,
   *  then Tag, Nacht and Licht as far as the mode has them - the first turn
   *  shows the first; then a row that stops at the last card and goes back to
   *  Home past the first - nothing wraps around (Chris, 2026-12-17). A press opens the card's screen
   *  (Wartung its minutes, highlighted to be set), which closes back onto the
   *  card; a long press goes home,
   *  and a card left alone until the display has been dark a while goes too.
   *
   *  On Home a press opens the menu, its cursor on "zurück", and a long press
   *  does nothing (Chris, 2026-12-17): the device may press its own button by
   *  accident, so no press and no long press alone, however often repeated,
   *  may reach an action. Every action needs a turn first. */
  class Dashboard: public MenuItem {
    enum class Card : uint8_t { MAINTENANCE, TASKS, ENTRY, GROW, DAY, NIGHT, LIGHT };
    static constexpr uint8_t MAX_CARDS = 7;

    FridgeController& fridge;
    UserInterface* ui;
    // -1 while Home is shown.
    int8_t card = -1;

    uint8_t cards(Card* list) const;
    void drawCard(Card shown);
    void drawHome();

  public:
    // A pointer, not a reference: UserInterface::push copies its arguments.
    Dashboard(FridgeController* fridge, UserInterface* ui);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    void backToStart() override { card = -1; }
  };

}
