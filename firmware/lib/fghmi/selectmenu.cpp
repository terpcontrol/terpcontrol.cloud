#include "selectmenu.h"

namespace fg {

  SelectMenu::SelectMenu(std::string title) : title(title) {}

  void SelectMenu::addOption(std::string name, std::function<void(void)> cb, RowValue value) {
    options.push_back({name, cb, nullptr, value});
  }

  void SelectMenu::addOption(std::string name, Icon8 icon, std::function<void(void)> cb, RowValue value) {
    addOption(name, cb, value);
    options.back().icon = icon.bits;
    has_icons = true;
  }

  // Its arrow does not count as an icon: the entries below stay at the left
  // edge and keep their full width.
  void SelectMenu::addBack(UserInterface* ui) {
    addOption(tr(Text::BACK), [ui]() { ui->pop(); });
    options.back().icon = ICON8_BACK.bits;
    starts_with_back = options.size() == 1;
  }

  void SelectMenu::select(unsigned int index) {
    if(index < options.size()) {
      selected = index;
    }
  }

  void SelectMenu::draw() {
    auto& display = UserInterface::display;
    drawHeader(title.c_str());
    if(options.empty()) {
      return;
    }
    if(selected < first) first = selected;
    if(selected >= first + VISIBLE_ROWS) first = selected - VISIBLE_ROWS + 1;

    const bool scrolls = options.size() > VISIBLE_ROWS;
    // Text runs up to this edge, the scroll bar sits right of it.
    const int16_t right = scrolls ? SCREEN_WIDTH - 3 : SCREEN_WIDTH;
    const int16_t list_x = has_icons ? 11 : 1;

    display.setTextSize(1);
    char value[24];
    for(unsigned int row = 0; row < VISIBLE_ROWS && first + row < options.size(); ++row) {
      const auto& option = options[first + row];
      const int16_t y = HEADER_HEIGHT + row * ROW_HEIGHT;
      const bool lit = first + row == selected;
      const uint16_t fg = lit ? SSD1306_BLACK : SSD1306_WHITE;
      if(lit) {
        display.fillRect(0, y - 1, right, ROW_HEIGHT, SSD1306_WHITE);
      }
      if(option.icon) {
        display.drawBitmap(1, y, option.icon, 8, 8, fg);
      }
      display.setTextColor(fg);
      // The back row's arrow takes the place of an icon column of its own.
      const int16_t label_x = option.icon && !has_icons ? 11 : list_x;
      const size_t columns = (right - 1 - label_x) / 6;
      size_t label_length = option.name.size() > columns ? columns : option.name.size();
      bool cut = false;

      size_t value_length = 0;
      if(option.value) {
        value[0] = 0;
        option.value(value, sizeof(value));
        value_length = strlen(value);
        // The value takes the right edge with a space before it. Where the
        // whole label does not fit beside it, the label is cut ("Sonnenunterg.
        // 30 Min") as long as enough of it stays to be read; otherwise the
        // value is left out.
        if(value_length && label_length + 1 + value_length > columns) {
          const size_t room = columns > value_length + 1 ? columns - value_length - 1 : 0;
          if(room >= MIN_CUT_LABEL) {
            label_length = room;
            cut = true;
          }
          else {
            value_length = 0;
          }
        }
      }

      display.setCursor(label_x, y);
      if(cut) {
        display.write(reinterpret_cast<const uint8_t*>(option.name.c_str()), label_length - 1);
        display.write('.');
      }
      else {
        display.write(reinterpret_cast<const uint8_t*>(option.name.c_str()), label_length);
      }
      if(value_length) {
        display.setCursor(right - 1 - (int16_t)value_length * 6, y);
        display.write(value);
      }
    }
    display.setTextColor(SSD1306_WHITE);

    if(scrolls) {
      const int16_t track = VISIBLE_ROWS * ROW_HEIGHT;
      const int16_t top = HEADER_HEIGHT - 1;
      int16_t thumb = track * VISIBLE_ROWS / options.size();
      if(thumb < 4) thumb = 4;
      const int16_t offset = (track - thumb) * first / (options.size() - VISIBLE_ROWS);
      display.drawFastVLine(SCREEN_WIDTH - 1, top, track, SSD1306_WHITE);
      display.fillRect(SCREEN_WIDTH - 2, top + offset, 2, thumb, SSD1306_WHITE);
    }
  }

  void SelectMenu::prev() {
    selected = selected > 0 ? selected - 1 : 0;
  }

  void SelectMenu::next() {
    if(!options.empty() && selected < options.size() - 1) {
      selected++;
    }
  }

  // A menu with a back row stands on it when it opens and again once a row
  // was used (Chris, 2026-12-17): the device may press its own button, so
  // presses alone must never reach an action, nor repeat one - every action
  // takes a turn of its own. The row's callback may pop this menu; a popped
  // screen is only freed after the tick, so the cursor can still be set.
  void SelectMenu::enter() {
    if(selected < options.size()) {
      const unsigned int used = selected;
      options[used].callback();
      if(starts_with_back) selected = 0;
    }
  }

  void SelectMenu::hold() {
    requestBack();
  }

}
