#pragma once

#include "userinterface.h"
#include "icons.h"
namespace fg {

  /** Writes the value a menu row shows beside its label ("25 °C"), or leaves
   *  the buffer empty for none. Called on every frame the row is visible, so
   *  it formats into the buffer and allocates nothing. */
  using RowValue = std::function<void(char* buf, size_t size)>;

  struct SelectMenuOption {
    std::string name;
    std::function<void(void)> callback;
    const uint8_t* icon;
    RowValue value;
  };

  /** A list under a title: five rows of 10 px, the selected one lit, a scroll
   *  bar when there are more, the current value of a row at its right edge
   *  where it fits. Turning moves, pressing opens, holding goes back. */
  class SelectMenu: public MenuItem {
    std::string title;
    std::vector<SelectMenuOption> options;
    unsigned int selected = 0;
    unsigned int first = 0;
    bool has_icons = false;
    bool starts_with_back = false;
  public:
    static constexpr unsigned int VISIBLE_ROWS = 5;
    static constexpr uint8_t ROW_HEIGHT = 10;
    // The shortest a label is cut to, its full stop included, to make room for its value.
    static constexpr size_t MIN_CUT_LABEL = 9;

    SelectMenu(std::string title = "");
    void setTitle(std::string title) { this->title = title; }
    void addOption(std::string name, std::function<void(void)> cb, RowValue value = nullptr);
    void addOption(std::string name, Icon8 icon, std::function<void(void)> cb, RowValue value = nullptr);
    /** The first row, "back": it closes the menu as the long press does. The
     *  cursor starts on it and comes back to it once a row was used, so a
     *  press alone only ever goes back; every row takes a turn. */
    void addBack(UserInterface* ui);
    void select(unsigned int index);
    unsigned int selectedIndex() const { return selected; }

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    bool collapsible() const override { return true; }
  };

}
