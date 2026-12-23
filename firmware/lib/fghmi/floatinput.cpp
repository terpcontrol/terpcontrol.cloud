#include "floatinput.h"

namespace fg {

  void formatWithUnit(char* buf, size_t size, float value, int precision, const char* unit) {
    const char* shown = unit;
    if(!strcmp(unit, "C")) {
      shown = L_deg "C";
      if(precision == 0) precision = degreesPrecision(value);
    }
    else if(!strcmp(unit, "PPM")) shown = "ppm";
    else if(!strcmp(unit, "min")) shown = tr(Text::UNIT_MIN);
    formatNumber(buf, size, value, precision);
    if(*shown) {
      size_t length = strlen(buf);
      snprintf(buf + length, size - length, " %s", shown);
    }
  }

  FloatInput::FloatInput(std::string name, float value, std::string unit, float min, float max, float step, float precision, std::function<void(float)> listener)
    : name(name), value(value), initial(value), unit(unit), min(min), max(max), step(step), precision(precision), listener(listener) {}

  void FloatInput::print(float shown, char* buf, size_t size) const {
    if(format) {
      format(shown, buf, size);
    }
    else {
      formatWithUnit(buf, size, shown, (int)precision, unit.c_str());
    }
  }

  void FloatInput::draw() {
    auto& display = UserInterface::display;
    drawHeader(name.c_str());

    char buf[24];
    print(value, buf, sizeof(buf));
    display.setTextSize(strlen(buf) > 10 ? 1 : 2);
    printCentered(buf, 18);

    char line[32];
    if(show_was) {
      print(initial, buf, sizeof(buf));
      snprintf(line, sizeof(line), tr(Text::WAS_VALUE), buf);
    }
    else {
      snprintf(line, sizeof(line), "%s", note.c_str());
    }
    display.setTextSize(1);
    printCentered(line, 37);

    drawHint(tr(press_hint), 47);
    drawHint(tr(Text::HINT_HOLD_CANCEL), 56);
  }

  void FloatInput::prev() {
    value -= step;
    if(value < min) {
      value = min;
    }
    changed = true;
  }

  void FloatInput::next()  {
    value += step;
    if(value > max) {
      value = max;
    }
    changed = true;
  }

  void FloatInput::enter() {
    listener(value);
  }

  void FloatInput::hold() {
    requestBack();
  }

}
