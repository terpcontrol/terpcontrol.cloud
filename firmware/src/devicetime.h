#pragma once

#include <functional>
#include <time.h>

#include "fghmi.h"

namespace fg {

  // The device keeps every time of day in UTC, and the cloud converts for the
  // app (docs/adr/0005). A device run without the cloud has nobody to convert
  // for it, so its owner can give the display an offset of its own: the
  // screens then show and take times on the wall clock, while what the device
  // keeps stays UTC. Without one the labels keep saying "(UTC)". Only a device
  // without WiFi uses it.
  /** Reads the offset from NVS; called once at boot, so the screens drawn on
   *  the busyui keeper never touch NVS. */
  void loadTimezone();
  bool timezoneIsSet();
  int timezoneOffsetMinutes();
  uint32_t utcToLocal(uint32_t seconds_of_day);
  uint32_t localToUtc(uint32_t seconds_of_day);

  /** The label of a time of day: the UTC one ("Licht an (UTC)") until an
   *  offset is set, then the plain one. */
  const char* timeLabel(Text utc_label, Text local_label);

  /** "06:30", a time of day in seconds past midnight. */
  void formatTimeOfDay(char* buf, size_t size, uint32_t seconds_of_day);

  /** "UTC", "UTC+1", "UTC+5:30", "UTC-3". */
  void formatTimezone(float minutes, char* buf, size_t size);

  /** Sets the clock's time of day and keeps its date, because readings from
   *  1970 are never sent. `timeofday` is the controller's UTC second of the
   *  day, `set_rtc` puts the new time on the battery clock. */
  void showClockEditor(UserInterface* ui, uint32_t* timeofday, std::function<void(time_t)> set_rtc);

  void showTimezoneEditor(UserInterface* ui, std::function<void()> done);

}
