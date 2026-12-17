#pragma once

#include "fghmi.h"

// The grow screens: the overview card, the open tasks and the quick entries.
// They exist once the cloud has pushed a grow since boot (grow::available());
// a device that never gets one shows none of them, so on an older server or
// without the cloud the menu is exactly the one without grows.
namespace fg {

  /** "Tag 29 · Blüte", the title Home carries while a grow stands in the
   *  place; false (and buf untouched) without one. */
  bool growTitle(char* buf, size_t size);

  /** "Tag 29", or "keiner" without a grow: the value of a menu row. */
  void growRowValue(char* buf, size_t size);

  /** "2 offen", or "Nichts offen". */
  void tasksRowValue(char* buf, size_t size);

  /** The menu's Grow row, on top below "zurück" - only once the cloud has
   *  pushed a grow, so without one the menu is the one every server and a
   *  device without the cloud get. */
  void addGrowRow(SelectMenu* menu, UserInterface* ui);

  /** The grow's cards as Home shows them, the whole screen but for the arrows
   *  at the bottom edges, which the caller draws. */
  void drawTasksCard();
  void drawEntryCard();
  void drawGrowCard();

  /** The grow's cards right of a Home that has no cards of its own (the
   *  plug, the fan and the light; the fridge's and the controller's Home,
   *  CardHome, places them itself): Aufgaben while any is open, Eintragen, and Grow while one
   *  stands in the place, all only once the cloud has pushed a grow. They
   *  follow the fridge's rules: the row ends at its last card and nothing
   *  wraps around, a press opens the card's screen, which closes onto Home,
   *  a long press goes home, and Home's own press and long press stay what
   *  they were - so every action takes a turn of its own. */
  class GrowCards {
    enum class Card : uint8_t { TASKS, ENTRY, GROW };
    static constexpr uint8_t MAX_CARDS = 3;
    // 0 on Home, n the n-th card to its right.
    int8_t pos = 0;
    uint8_t cards(Card* list) const;
  public:
    /** Draws the card shown and returns true; false on Home, which then
     *  draws itself and calls drawHomeArrow(). */
    bool draw();
    /** The arrow at Home's bottom right edge while there are cards to turn to. */
    void drawHomeArrow();
    void prev();
    void next();
    /** Opens the card's screen and returns true; false on Home. */
    bool enter(UserInterface* ui);
    void home() { pos = 0; }
  };

  void showGrowMenu(UserInterface* ui);
  void showGrowCard(UserInterface* ui);
  void showTasks(UserInterface* ui);
  void showEntries(UserInterface* ui);

}
