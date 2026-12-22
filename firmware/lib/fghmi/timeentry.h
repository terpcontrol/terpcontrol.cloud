#pragma once

#include "userinterface.h"

namespace fg {

  /** Sets a time of day: hours, then minutes, the part being changed lit, the
   *  old time beneath. Holding steps back to the hours, from there out
   *  without saving. */
  class TimeEntry: public MenuItem {
    int hours = 0;
    int minutes = 0;
    uint32_t initial;
    unsigned int stage = 0;
    std::string name;
    std::function<void(std::uint32_t)> callback;
  public:
    TimeEntry(std::string name, uint32_t value, std::function<void(std::uint32_t)> callback);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    bool collapsible() const override { return true; }
  };

}
