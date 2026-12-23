#pragma once

#include <functional>
#include <time.h>

#include "fghmi.h"

namespace fg {

  class Fridgecloud;

  // Pieces of the redesigned device menu that the fridge and the controller
  // share: the light window and the System menu. Both keep their light times
  // in UTC seconds of the day and decide day and night with the same
  // comparisons, so one reading of the window fits both.

  /** "06–24 Uhr"; with minutes the times alone, as the suffix would not fit
   *  beside the label. Light out at midnight reads as the end of the day. A
   *  light that never goes out - the cloud writes both times past a day for
   *  it - or never comes on reads as "24 h" or "0 h" (Chris, 2026-12-17). */
  void formatLightWindow(uint32_t day, uint32_t night, char* buf, size_t size);

  /** Light on, then light off, on the display's wall clock; kept in UTC. Both
   *  times first, then one save: a long press on the second cancels the first
   *  too. Unchanged, nothing is written - the cloud writes some windows in
   *  forms the editor cannot show (lightWindowTimes in shared-types): a light
   *  that never goes out as both times past a day, one out at midnight UTC as
   *  23:59:59. Saved back as shown, the one would turn into a light that never
   *  comes on, the other go out a minute early. */
  void editLightWindow(UserInterface* ui, uint32_t* day, uint32_t* night, std::function<void()> save);

  /** The work modes to choose from, the one in force ticked. A mode this
   *  firmware does not know ticks none and opens on the first, "aus": pressed
   *  through without a turn it stays as it is, or it would switch the device
   *  off. `save` gets the mode chosen and closes the picker. */
  void editWorkMode(UserInterface* ui, const String& current, const char* const* modes, const Text* names, size_t count,
                    std::function<void(const char*)> save);

  /** "24 °C · 70 %": the targets of a day or a night, as far as the mode
   *  regulates them - null for what it does not. */
  void formatDayNightTargets(char* buf, size_t size, const float* temperature, const float* humidity);

  /** Day or night in one go: the temperature, then the humidity, as far as
   *  the mode regulates them (null for what it does not). Each is saved as it
   *  is pressed. */
  void editDayNightTargets(UserInterface* ui, bool day, float* temperature, float* humidity, std::function<void()> save);

  /** System: WLAN, the clock, the time zone (only without WiFi), the
   *  language, the restart and the restart after a lost connection.
   *  `timeofday` is the controller's UTC second of the day, `set_rtc` puts a
   *  new time on the battery clock, and `rebuild_menu` builds the main menu
   *  again under it once the language changed. */
  void showDeviceSystemMenu(UserInterface* ui, Fridgecloud* cloud, uint32_t* timeofday,
                            std::function<void(time_t)> set_rtc, std::function<void()> rebuild_menu);

}
