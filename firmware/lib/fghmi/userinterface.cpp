#include "fghmi.h"
#include "icons.h"
#include <math.h>
#include <limits.h>
#include <string.h>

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

  Display UserInterface::display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);
  uint8_t (*UserInterface::status_provider)() = nullptr;

#ifdef SERIAL_CONSOLE
  size_t RecordingDisplay::write(uint8_t c) {
    if(c != '\n' && c != '\r') {
      // A character not where the last one left the cursor starts a new run.
      if(cursor_x != next_x_ || cursor_y != next_y_) {
        if(text_length_) {
          append('\n');
        }
        // Dark text on a light ground - how a menu marks what is selected - gets a '*'.
        char position[16];
        int length = snprintf(position, sizeof(position), "%d,%d%s ", cursor_x, cursor_y,
                              textcolor == SSD1306_BLACK ? "*" : "");
        for(int i = 0; i < length && i < (int)sizeof(position) - 1; i++) {
          append(position[i]);
        }
      }
      append((char)c);
    }
    size_t written = Adafruit_SSD1306::write(c);
    next_x_ = cursor_x;
    next_y_ = cursor_y;
    return written;
  }

  void RecordingDisplay::clearDisplay() {
    text_length_ = 0;
    next_x_ = -1;
    next_y_ = -1;
    Adafruit_SSD1306::clearDisplay();
  }
#endif

  UserInterface::UserInterface() {}

  void UserInterface::init() {
    if(!UserInterface::display.begin(SSD1306_SWITCHCAPVCC, SCREEN_ADDRESS)) {
      Serial.println(F("SSD1306 allocation failed"));
      for(;;); // Don't proceed, loop forever
    }


    UserInterface::display.cp437(true);
    // A line too long for its place is cut at the edge rather than wrapped
    // over whatever stands below it.
    UserInterface::display.setTextWrap(false);
    UserInterface::display.clearDisplay();
    UserInterface::display.display();
  }

  void UserInterface::loop() {
    UserInterface::display.clearDisplay();

    // Asked of the screen on top rather than fixed, so a screen that wants to
    // stay readable while somebody walks away and does something can say so.
    auto max_idle_ticks = items.size() ? (*items.rbegin())->idleTicks() : MAX_IDLE_TICKS;

    if(idle_ticks >= max_idle_ticks) {
      if(current_action == UiAction::HOLD) {
        // A long press is never an accident, and it is the way to
        // maintenance: it wakes the display and acts at once.
        idle_ticks = 0;
        dark_ticks = 0;
        pending_steps = 0;
      }
      else {
        // A dark display takes whatever else woke it only as the knock that woke it.
        if(current_action != UiAction::NONE || pending_steps != 0) {
          idle_ticks = 0;
          dark_ticks = 0;
          current_action = UiAction::NONE;
          pending_steps = 0;
        }
        else if(dark_ticks < COLLAPSE_AFTER_DARK_TICKS && ++dark_ticks == COLLAPSE_AFTER_DARK_TICKS) {
          collapseToHome();
        }
        UserInterface::display.display();
        return;
      }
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

      if(active_item->back_requested) {
        active_item->back_requested = false;
        if(items.size() && *items.rbegin() == active_item) {
          pop();
        }
      }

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
      // Woken, as loop() wakes it: what woke it does nothing else - but a
      // long press, which loop() takes once the loop task is free again.
      idle_ticks = 0;
      dark_ticks = 0;
      if(current_action != UiAction::HOLD) {
        current_action = UiAction::NONE;
      }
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

  void UserInterface::collapseToHome() {
    while(items.size() > 1 && (*items.rbegin())->collapsible()) {
      pop();
    }
    // Dark stays dark, even if the screen now on top would stay lit longer.
    idle_ticks = UINT_MAX;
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


  void drawHeader(const char* title) {
    auto& display = UserInterface::display;
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    const uint8_t status = UserInterface::status_provider ? UserInterface::status_provider() : 0;
    // The title runs up to the first status icon, with a gap of 2 px.
    int16_t icons_x = SCREEN_WIDTH;
    if(status & STATUS_WIFI_CONFIGURED) icons_x = (status & STATUS_WIFI) ? 110 : 120;
    if(status & STATUS_MAINTENANCE) icons_x = 100;
    const size_t max_title = (icons_x - 2) / 6;
    const size_t length = strlen(title);
    display.setCursor(0, 0);
    display.write(reinterpret_cast<const uint8_t*>(title), length > max_title ? max_title : length);

    // A device nobody connected shows no WiFi state at all: without a network
    // that is how it is meant to run, not a fault.
    if(status & STATUS_WIFI_CONFIGURED) {
      display.drawBitmap(120, 0, (status & STATUS_WIFI) ? ICON8_WIFI.bits : ICON8_WIFI_OFF.bits, 8, 8, SSD1306_WHITE);
      if(status & STATUS_WIFI) {
        display.drawBitmap(110, 0, (status & STATUS_CLOUD) ? ICON8_CLOUD.bits : ICON8_CLOUD_OFF.bits, 8, 8, SSD1306_WHITE);
      }
    }
    if(status & STATUS_MAINTENANCE) {
      display.drawBitmap(100, 0, ICON8_WRENCH.bits, 8, 8, SSD1306_WHITE);
    }
    display.drawFastHLine(0, 9, SCREEN_WIDTH, SSD1306_WHITE);
  }

  void drawHint(const char* text, uint8_t y) {
    UserInterface::display.setTextSize(1);
    UserInterface::display.setTextColor(SSD1306_WHITE);
    printCentered(text, y);
  }

  // Integer arithmetic rather than printf's %f: the busyui keeper draws on a
  // small stack, and newlib's float formatting alone takes about 1.5 KB of it.
  void formatNumber(char* buf, size_t size, float value, int precision) {
    if(size == 0) return;
    if(precision < 0) precision = 0;
    if(precision > 3) precision = 3;
    long scale = 1;
    for(int i = 0; i < precision; ++i) scale *= 10;
    // Beyond this the scaled value would not fit a 32-bit long.
    if(isnan(value) || isinf(value) || fabsf(value) > 2e9f / scale) {
      snprintf(buf, size, "--");
      return;
    }
    long scaled = lroundf(fabsf(value) * scale);
    // "-0" and "-0,0" for a value that rounds to zero read as 0.
    const bool negative = value < 0 && scaled != 0;
    char digits[16];
    int n = 0;
    do {
      digits[n++] = '0' + scaled % 10;
      scaled /= 10;
    } while((scaled > 0 || n <= precision) && n < (int)sizeof(digits));
    size_t out = 0;
    if(negative && out + 1 < size) buf[out++] = '-';
    while(n > 0 && out + 1 < size) {
      if(n == precision) buf[out++] = language() == Lang::DE ? ',' : '.';
      if(out + 1 < size) buf[out++] = digits[--n];
    }
    buf[out] = 0;
  }

}
