#pragma once

#include "userinterface.h"

namespace fg {

  class FridgeController;

  /** Home: temperature and humidity large with their targets, CO2 and the
   *  light beneath, and at the bottom the maintenance running or the way to
   *  the menu.
   *
   *  Turning brings up full-screen cards, one per everyday job - Aufgaben,
   *  Eintragen and Grow while the cloud pushes a grow, then Wartung, Tag,
   *  Nacht and Licht as far as the mode has them - in a ring with Home: on
   *  past the last card, or back past the first, is Home again. A press acts
   *  on the card shown (Wartung starts or ends at once, the others open their
   *  screen), a long press goes home, and a card left alone goes too.
   *
   *  On Home a press opens the menu, its cursor on "zurück", and a long press
   *  does nothing (Chris, 2026-12-17): the device may press its own button by
   *  accident, so no press and no long press alone, however often repeated,
   *  may reach an action. Every action needs a turn first. */
  class Dashboard: public MenuItem {
    enum class Card : uint8_t { TASKS, ENTRY, GROW, MAINTENANCE, DAY, NIGHT, LIGHT };
    static constexpr uint8_t MAX_CARDS = 7;
    static constexpr uint32_t CARD_SHOWN_MS = 30000;

    FridgeController& fridge;
    UserInterface* ui;
    // -1 while Home is shown.
    int8_t card = -1;
    uint32_t card_touched_ms = 0;
    // What the maintenance card said when it was drawn: a press acts on that.
    bool card_said_running = false;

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
  };

}
