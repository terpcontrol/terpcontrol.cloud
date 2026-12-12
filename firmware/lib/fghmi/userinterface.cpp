#include "fghmi.h"

#include <SPI.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

#define FONT_HEADER FreeSans9pt7b
#define FONT_VALUE FreeSansBold18pt7b

#include <sstream>
#include <iomanip>



// Declaration for an SSD1306 display connected to I2C (SDA, SCL pins)
// The pins for I2C are defined by the Wire-library.
// On an arduino UNO:       A4(SDA), A5(SCL)
// On an arduino MEGA 2560: 20(SDA), 21(SCL)
// On an arduino LEONARDO:   2(SDA),  3(SCL), ...
#define OLED_RESET     -1 // Reset pin # (or -1 if sharing Arduino reset pin)
#define SCREEN_ADDRESS 0x3C ///< See datasheet for Address; 0x3D for 128x64, 0x3C for 128x32


namespace fg {

  MenuItem::~MenuItem() {}

  Adafruit_SSD1306 UserInterface::display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);

  UserInterface::UserInterface() {}

  void UserInterface::init() {
    if(!UserInterface::display.begin(SSD1306_SWITCHCAPVCC, SCREEN_ADDRESS)) {
      Serial.println(F("SSD1306 allocation failed"));
      for(;;); // Don't proceed, loop forever
    }


    UserInterface::display.cp437(true);
    UserInterface::display.clearDisplay();
    UserInterface::display.display();
  }

  void UserInterface::loop() {
    UserInterface::display.clearDisplay();

    // Asked of the screen on top rather than fixed, so a screen that wants to
    // stay readable while somebody walks away and does something can say so.
    auto max_idle_ticks = items.size() ? (*items.rbegin())->idleTicks() : MAX_IDLE_TICKS;

    if(idle_ticks >= max_idle_ticks) {
      // A dark display takes whatever woke it only as the knock that woke it.
      if(current_action != UiAction::NONE || pending_steps != 0) {
        idle_ticks = 0;
        current_action = UiAction::NONE;
        pending_steps = 0;
      }
      UserInterface::display.display();
      return;
    }

    if(items.size()) {
      auto active_item = *items.rbegin();

      // The knob first: every step turned since the last tick, for as long as
      // the screen they were meant for is on top.
      if(pending_steps != 0) {
        idle_ticks = 0;
      }
      while(pending_steps != 0 && items.size() && *items.rbegin() == active_item) {
        if(pending_steps > 0) {
          --pending_steps;
          active_item->next();
        }
        else {
          ++pending_steps;
          active_item->prev();
        }
      }
      pending_steps = 0;

      if(items.size() && *items.rbegin() == active_item) {
        switch(current_action) {
          case UiAction::ENTER:
            active_item->enter();
            idle_ticks = 0;
            break;
          case UiAction::HOLD:
            active_item->hold();
            idle_ticks = 0;
            break;
          case UiAction::PREV:
            active_item->prev();
            idle_ticks = 0;
            break;
          case UiAction::NEXT:
            active_item->next();
            idle_ticks = 0;
            break;
          case UiAction::NONE:
          default:
            if(idle_ticks < max_idle_ticks) idle_ticks++;
            break;
        }
      }
      current_action = UiAction::NONE;

      // Drawn after the input, so the screen shows what the knob just did
      // rather than what it showed a tick before. An entry may have opened or
      // closed a screen: the one on top now is drawn (a closed one is only
      // freed by cleanup(), after this).
      if(items.size()) {
        (*items.rbegin())->draw();
      }
    }
    UserInterface::display.display();
  }

  void UserInterface::busyFrame(int steps) {
    step(steps);

    auto max_idle_ticks = items.size() ? (*items.rbegin())->idleTicks() : MAX_IDLE_TICKS;
    if(idle_ticks >= max_idle_ticks) {
      if(current_action == UiAction::NONE && pending_steps == 0) {
        return;
      }
      // Woken, as loop() wakes it: what woke it does nothing else.
      idle_ticks = 0;
      current_action = UiAction::NONE;
      pending_steps = 0;
    }
    if(!items.size()) {
      return;
    }

    auto active_item = *items.rbegin();
    if(pending_steps != 0) {
      idle_ticks = 0;
    }
    for(; pending_steps > 0; --pending_steps) active_item->next();
    for(; pending_steps < 0; ++pending_steps) active_item->prev();

    UserInterface::display.clearDisplay();
    active_item->draw();
    UserInterface::display.display();
  }

  void UserInterface::pop() {
    Serial.print("POP ");
    Serial.print(reinterpret_cast<uint32_t>(this));
    if(items.size()) {
      delete_items.push_back(*items.rbegin());
      items.pop_back();
    }
    Serial.print(" COUNT:");
    Serial.println(items.size());
  }

  void UserInterface::cleanup() {
    for(auto ptr : delete_items) {
      delete ptr;
    }
    delete_items.clear();
  }

  void printCentered(const char* text, uint8_t y) {
    int16_t  x1, y1;
    uint16_t w, h;

    UserInterface::display.getTextBounds(text, 0, y, &x1, &y1, &w, &h);
    UserInterface::display.setCursor((SCREEN_WIDTH - w) / 2, y1);
    UserInterface::display.write(text);
  }

}