#pragma once

#define SSD1306_NO_SPLASH
#define SCREEN_WIDTH 128 // OLED display width, in pixels
#define SCREEN_HEIGHT 64 // OLED display height, in pixels

#include <SPI.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

#include "lang.h"

#include <unordered_map>
#include <functional>
#include <memory>
#include <vector>

namespace fg {

  class UserInterface;

  // The ui loop runs ten times a second (UI_TICK_INTERVAL in main.cpp), and
  // idle limits are counted in those ticks rather than milliseconds because
  // that is what the loop has to hand.
  static constexpr unsigned int UI_TICKS_PER_SECOND = 10;
  static constexpr unsigned int MAX_IDLE_TICKS = UI_TICKS_PER_SECOND * 30;

  class MenuItem {
  protected:
  public:
    bool visible = true;
    bool editing = false;
    bool changed = false;
    virtual void draw() = 0;
    virtual void prev() = 0;
    virtual void next() = 0;
    virtual void enter() = 0;
    virtual void hold() = 0;

    /** How long the display stays lit on this screen with nobody turning the
     *  knob. Half a minute suits a screen somebody is standing in front of;
     *  one that sends them off to do something elsewhere can ask for longer. */
    virtual unsigned int idleTicks() const { return MAX_IDLE_TICKS; }

    virtual ~MenuItem();
  };


#ifdef SERIAL_CONSOLE
  /** The display, keeping a note of the text drawn on the current frame.
   *
   *  Every character the screens print passes through write(), so this is
   *  the one place that sees what the screen says, as text, without the
   *  screens knowing. Only in development builds with the serial console
   *  (src/serialconsole.h), which hands it out
   *  beside the framebuffer, so somebody who cannot stand in front of the
   *  device can read it. Each run of text is noted as "x,y text" on a line of
   *  its own, x and y the cursor it starts at (the top left for the built-in
   *  font, the baseline for the others), "x,y* text" when it is dark on light
   *  as the selected entry of a menu is; what does not fit is dropped. Bitmaps and lines are only in the
   *  framebuffer. clearDisplay() starts a new frame; it hides the base's,
   *  which is not virtual, so it holds for every call made on this type. */
  class RecordingDisplay : public Adafruit_SSD1306 {
  public:
    static constexpr size_t TEXT_CAPACITY = 256;

    using Adafruit_SSD1306::Adafruit_SSD1306;
    // Overriding one write() would hide Print's others (strings, buffers),
    // which all end up in this one.
    using Adafruit_SSD1306::write;

    size_t write(uint8_t c) override;
    void clearDisplay();

    const char* text() const { return text_; }
    size_t textLength() const { return text_length_; }

  private:
    char text_[TEXT_CAPACITY];
    uint16_t text_length_ = 0;
    int16_t next_x_ = -1;
    int16_t next_y_ = -1;

    void append(char c) {
      if(text_length_ < TEXT_CAPACITY) {
        text_[text_length_++] = c;
      }
    }
  };

  using Display = RecordingDisplay;
#else
  using Display = Adafruit_SSD1306;
#endif

  enum UiAction {
    NONE, PREV, NEXT, ENTER, HOLD
  };

  class UserInterface {

    UiAction current_action = UiAction::NONE;
    // Knob steps since the last ui tick, positive turning right. Counted
    // rather than kept as one action, so a quick turn moves as far as it was
    // turned instead of one entry per tick.
    int pending_steps = 0;
    static constexpr int MAX_PENDING_STEPS = 20;

    std::vector<MenuItem*> items;
    std::vector<MenuItem*> delete_items;
    std::function<void(void)> change_listener;

    unsigned int idle_ticks = 0;

  public:
    static Display display;

    UserInterface();

    void init();
    void loop();

    template<class T, class... Args>
    T* push(Args... args) {
      auto item = new T(args...);
      items.push_back(reinterpret_cast<MenuItem*>(item));
      return item;
    }

    void pop();
    void cleanup();

    template<class T>
    void onChange(T&& fn) {
      change_listener = fn;
    }

    void prev() { step(-1); }
    void next() { step(1); }
    void step(int steps) {
      pending_steps += steps;
      if(pending_steps > MAX_PENDING_STEPS) pending_steps = MAX_PENDING_STEPS;
      if(pending_steps < -MAX_PENDING_STEPS) pending_steps = -MAX_PENDING_STEPS;
    }
    void enter() { current_action = UiAction::ENTER; }
    void hold() { current_action = UiAction::HOLD; }
    bool isIdle() const { return idle_ticks >= MAX_IDLE_TICKS; }

    /** Whether the display has gone dark: the screen on top was left alone
     *  for as long as it asks for. The next action then only wakes it. */
    bool isAsleep() const {
      auto max_idle_ticks = items.size() ? (*items.rbegin())->idleTicks() : MAX_IDLE_TICKS;
      return idle_ticks >= max_idle_ticks;
    }

    /** Wakes a dark display - the action given is only taken as the knock
     *  that wakes it - or keeps a lit one lit for the next keys, so they do
     *  not land on a display that went dark in between. */
    void wake() {
      if(isAsleep()) {
        current_action = UiAction::PREV;
      }
      else {
        idle_ticks = 0;
      }
    }

    /** How many screens are stacked: 1 is the dashboard, each menu opened adds one. */
    size_t depth() const { return items.size(); }
    /** A frame drawn by another task while the loop task waits on the network
     *  (src/busyui.cpp): the knob's steps applied to the screen on top and a
     *  redraw, nothing that opens or closes a screen - a press waits for
     *  loop(). Only while the loop task cannot touch the screens. */
    void busyFrame(int steps);
  };

  void printCentered(const char* text, uint8_t y);
}