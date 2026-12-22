#include "selectinput.h"

namespace fg {

  SelectInput::SelectInput(std::string name, uint32_t value, std::vector<std::string> options, std::function<void(uint32_t)> listener)
    : name(name), value(value < options.size() ? value : 0), initial(value), options(options), listener(listener) {}

  void SelectInput::draw() {
    auto& display = UserInterface::display;
    drawHeader(name.c_str());
    if(options.empty()) {
      return;
    }

    if(value < first) first = value;
    if(value >= first + VISIBLE_ROWS) first = value - VISIBLE_ROWS + 1;
    const bool scrolls = options.size() > VISIBLE_ROWS;
    const int16_t right = scrolls ? SCREEN_WIDTH - 3 : SCREEN_WIDTH;

    display.setTextSize(1);
    for(unsigned int row = 0; row < VISIBLE_ROWS && first + row < options.size(); ++row) {
      const unsigned int index = first + row;
      const int16_t y = HEADER_HEIGHT + row * 10;
      const bool lit = index == value;
      if(lit) {
        display.fillRect(0, y - 1, right, 10, SSD1306_WHITE);
      }
      display.setTextColor(lit ? SSD1306_BLACK : SSD1306_WHITE);
      display.setCursor(1, y);
      const size_t max_label = (right - 10) / 6;
      const std::string& option = options[index];
      // An option may carry a line break from a message; the list shows its first line.
      size_t length = option.find('\n');
      if(length == std::string::npos) length = option.size();
      display.write(reinterpret_cast<const uint8_t*>(option.c_str()), length > max_label ? max_label : length);
      if(mark_current && index == initial) {
        display.setCursor(right - 7, y);
        display.write(L_check);
      }
    }
    display.setTextColor(SSD1306_WHITE);

    if(scrolls) {
      const int16_t track = VISIBLE_ROWS * 10;
      const int16_t top = HEADER_HEIGHT - 1;
      int16_t thumb = track * VISIBLE_ROWS / options.size();
      if(thumb < 4) thumb = 4;
      const int16_t offset = (track - thumb) * first / (options.size() - VISIBLE_ROWS);
      display.drawFastVLine(SCREEN_WIDTH - 1, top, track, SSD1306_WHITE);
      display.fillRect(SCREEN_WIDTH - 2, top + offset, 2, thumb, SSD1306_WHITE);
    }

    if(!required) {
      drawHint(tr(Text::HINT_HOLD_CANCEL), 56);
    }
  }

  void SelectInput::prev() {
    if(value > 0) {
      value -= 1;
      changed = true;
    }
  }

  void SelectInput::next()  {
    if(value + 1 < options.size()) {
      value += 1;
      changed = true;
    }
  }

  void SelectInput::enter() {
    if(value < options.size()) {
      listener(value);
    }
  }

  void SelectInput::hold() {
    if(!required) {
      requestBack();
    }
  }

}
