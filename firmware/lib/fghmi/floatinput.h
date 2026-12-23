#pragma once

#include "userinterface.h"

namespace fg {

  /** Writes a value as an editor shows it, unit included ("UTC+5:30"). */
  using ValueFormat = void (*)(float value, char* buf, size_t size);

  /** Changes one number: the new value large, the old one beneath it. Pressing
   *  saves, holding leaves it as it was. */
  class FloatInput: public MenuItem {
    std::string name;
    float value;
    float initial;
    std::string unit;
    float min, max, step, precision;
    std::function<void(float)> listener;
    ValueFormat format = nullptr;
    Text press_hint = Text::HINT_PRESS_SAVE;
    // The line beneath the value: what it was before, or a note of the caller's.
    std::string note;
    bool show_was = true;

    void print(float shown, char* buf, size_t size) const;

  public:
    FloatInput(std::string name, float value, std::string unit, float min, float max, float step, float precision, std::function<void(float)> listener);
    void setFormat(ValueFormat format) { this->format = format; }
    /** What pressing does, when it is not "save": "Drücken: eintragen". */
    void setPressHint(Text hint) { press_hint = hint; }
    /** A line of the caller's in place of "bisher …", for a value that was
     *  never set (an amount being entered); empty leaves the line blank. */
    void setNote(std::string note) { this->note = note; show_was = false; }
    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    bool collapsible() const override { return true; }
  };

  /** A value with its unit as the display language writes it: "25,5 °C",
   *  "800 ppm", "30 Min"; the units are the ones the menus pass ("C", "PPM", "min").
   *  Precision 0 still shows the half of a temperature (degreesPrecision). */
  void formatWithUnit(char* buf, size_t size, float value, int precision, const char* unit);
}
