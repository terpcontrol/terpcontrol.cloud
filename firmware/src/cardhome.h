#pragma once

#include "userinterface.h"

namespace fg {

  /** Home in the middle of a row of full-screen cards, one per everyday job
   *  (Chris, 2026-12-17) - the fridge's and the controller's Home: to the left
   *  Tag, Nacht and Licht as far as the mode has them; to the right Wartung,
   *  then Aufgaben, Eintragen and Grow while the cloud pushes a grow. Each
   *  side ends at its last card - turning on does nothing there, and nothing
   *  wraps around - and the arrows at the bottom edges show only where a turn
   *  leads. A press opens the card's screen (Wartung its minutes, highlighted
   *  to be set), which closes onto Home, so every action takes a turn of its
   *  own; a long press goes home, and a card left alone until the display has
   *  been dark a while goes too.
   *
   *  On Home a press opens the menu, its cursor on "zurück", and a long press
   *  does nothing (Chris, 2026-12-17): the device may press its own button by
   *  accident, so no press and no long press alone, however often repeated,
   *  may reach an action. Every action needs a turn first.
   *
   *  A hardware type says what its mode regulates and draws the top of its
   *  Home; the cards, the row and the bottom line are the same for all. */
  class CardHome: public MenuItem {
    enum class Card : uint8_t { MAINTENANCE, TASKS, ENTRY, GROW, DAY, NIGHT, LIGHT };
    static constexpr uint8_t MAX_CARDS = 7;

    // 0 on Home, -n the n-th card to its left, +n the n-th to its right.
    int8_t pos = 0;

    // The cards of each side, counted outwards from Home.
    uint8_t leftCards(Card* list);
    uint8_t rightCards(Card* list);
    void drawCard(Card shown);
    void drawFooter(bool left, bool right);

  protected:
    UserInterface* ui;

    explicit CardHome(UserInterface* ui) : ui(ui) {}

    // What the mode regulates by day and by night: the Tag and Nacht cards
    // show these targets, and exist while either is regulated.
    virtual bool dayNightTemperature() = 0;
    virtual bool dayNightHumidity() = 0;
    virtual float targetTemperature(bool day) = 0;
    virtual float targetHumidity(bool day) = 0;
    // Whether the mode has a light window, for the Licht card.
    virtual bool hasLight() = 0;
    virtual void formatLightTimes(char* buf, size_t size) = 0;
    virtual float lightOutput() = 0;
    virtual bool isDay() = 0;
    virtual unsigned int maintenanceMinutesLeft() = 0;

    /** Home above its bottom line: the header and the readings. */
    virtual void drawHome() = 0;

    virtual void openMenu() = 0;
    virtual void openMaintenance() = 0;
    virtual void openDayNight(bool day) = 0;
    virtual void openLightTimes() = 0;

    /** The arrows at the bottom edges, which say which way a turn leads on. */
    static void drawArrows(bool left, bool right, int16_t y, uint16_t color);

  public:
    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    void backToStart() override { pos = 0; }
  };

  /** A large value with its unit in small type at its top right; returns where it ends. */
  int16_t drawLarge(int16_t x, int16_t y, const char* value, const char* unit);

  /** Without the space formatWithUnit puts before the unit: Home's small lines
   *  have two columns of 12 characters at most ("Ziel 24,5°C", "CO2 1200ppm"). */
  void formatCompact(char* buf, size_t size, float value, int precision, const char* unit);

}
