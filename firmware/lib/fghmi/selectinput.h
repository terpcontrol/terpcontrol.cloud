#pragma once

#include "userinterface.h"

namespace fg {

  /** Picks one of a few options: all of them as a list, the one in force
   *  ticked. Pressing takes the lit one, holding leaves it as it was. */
  class SelectInput: public MenuItem {
    std::string name;
    uint32_t value;
    uint32_t initial;
    unsigned int first = 0;
    std::vector<std::string> options;
    std::function<void(uint32_t)> listener;
    bool mark_current = true;
    bool required = false;

  public:
    static constexpr unsigned int VISIBLE_ROWS = 4;

    SelectInput(std::string name, uint32_t value, std::vector<std::string> options, std::function<void(uint32_t)> listener);
    /** A question rather than a setting (a confirmation, an action, a pick
     *  from a list): nothing is in force, so no option is ticked. */
    void markCurrent(bool mark) { mark_current = mark; }
    /** A choice that has to be made (the language at first boot): holding
     *  does not cancel it, and it stays when the display collapses. */
    void require() { required = true; }
    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    bool collapsible() const override { return !required; }
  };
}
