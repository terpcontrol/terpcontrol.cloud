#pragma once

#include "userinterface.h"

namespace fg {

  class FridgeController;

  /** Home: temperature and humidity large with their targets, CO2 and the
   *  light beneath, and at the bottom the maintenance running or the way to
   *  the menu.
   *
   *  Home stands in the middle of a row of full-screen cards, one per
   *  everyday job (Chris, 2026-12-17): to the left Tag, Nacht and Licht as
   *  far as the mode has them; to the right Wartung, then Aufgaben, Eintragen
   *  and Grow while the cloud pushes a grow. Each side ends at its last card -
   *  turning on does nothing there, and nothing wraps around - and the arrows
   *  at the bottom edges show only where a turn leads. A press opens the
   *  card's screen (Wartung its minutes, highlighted to be set), which closes
   *  onto Home, so every action takes a turn of its own; a long press goes
   *  home, and a card left alone until the display has been dark a while
   *  goes too.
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
    // 0 on Home, -n the n-th card to its left, +n the n-th to its right.
    int8_t pos = 0;

    // The cards of each side, counted outwards from Home.
    uint8_t leftCards(Card* list) const;
    uint8_t rightCards(Card* list) const;
    void drawArrows(bool left, bool right, int16_t y, uint16_t color);
    void drawCard(Card shown);
    void drawHome(bool left, bool right);

  public:
    // A pointer, not a reference: UserInterface::push copies its arguments.
    Dashboard(FridgeController* fridge, UserInterface* ui);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    void backToStart() override { pos = 0; }
  };

}
