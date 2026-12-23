#include "devicetime.h"
#include "settings.h"
#include "wifi.h"
#include <sys/time.h>

namespace fg {

  static constexpr const char* TIMEZONE_NVS_KEY = "ui_tz";
  // Stored as quarter hours plus this bias, so 0 stays "never set".
  static constexpr int TIMEZONE_BIAS = 100;
  static constexpr int MIN_OFFSET_MINUTES = -12 * 60;
  static constexpr int MAX_OFFSET_MINUTES = 14 * 60;
  static constexpr uint32_t SECONDS_PER_DAY = 86400;

  static bool loaded = false;
  static bool is_set = false;
  static int offset_minutes = 0;

  void loadTimezone() {
    if(loaded) return;
    const uint8_t stored = settings().getU8(TIMEZONE_NVS_KEY);
    if(stored) {
      const int minutes = (stored - TIMEZONE_BIAS) * 15;
      if(minutes >= MIN_OFFSET_MINUTES && minutes <= MAX_OFFSET_MINUTES) {
        offset_minutes = minutes;
        is_set = true;
      }
    }
    loaded = true;
  }

  // Applies only while the device runs without WiFi: a connected device's
  // times are kept on the wall clock by the cloud, which moves them for summer
  // time - a fixed offset on top would be an hour off half the year.
  bool timezoneIsSet() {
    loadTimezone();
    return is_set && !wifiIsConfigured();
  }

  int timezoneOffsetMinutes() {
    return timezoneIsSet() ? offset_minutes : 0;
  }

  static uint32_t shift(uint32_t seconds_of_day, int minutes) {
    const int32_t shifted = (int32_t)(seconds_of_day % SECONDS_PER_DAY) + minutes * 60;
    return (uint32_t)((shifted % (int32_t)SECONDS_PER_DAY + (int32_t)SECONDS_PER_DAY) % (int32_t)SECONDS_PER_DAY);
  }

  uint32_t utcToLocal(uint32_t seconds_of_day) {
    return shift(seconds_of_day, timezoneOffsetMinutes());
  }

  uint32_t localToUtc(uint32_t seconds_of_day) {
    return shift(seconds_of_day, -timezoneOffsetMinutes());
  }

  const char* timeLabel(Text utc_label, Text local_label) {
    return tr(timezoneIsSet() ? local_label : utc_label);
  }

  void formatTimeOfDay(char* buf, size_t size, uint32_t seconds_of_day) {
    seconds_of_day %= SECONDS_PER_DAY;
    snprintf(buf, size, "%02u:%02u", (unsigned)(seconds_of_day / 3600), (unsigned)(seconds_of_day % 3600 / 60));
  }

  void formatTimezone(float value, char* buf, size_t size) {
    const int minutes = (int)roundf(value);
    if(minutes == 0) {
      snprintf(buf, size, "UTC");
      return;
    }
    const int magnitude = minutes < 0 ? -minutes : minutes;
    if(magnitude % 60) {
      snprintf(buf, size, "UTC%c%d:%02d", minutes < 0 ? '-' : '+', magnitude / 60, magnitude % 60);
    }
    else {
      snprintf(buf, size, "UTC%c%d", minutes < 0 ? '-' : '+', magnitude / 60);
    }
  }

  void showClockEditor(UserInterface* ui, uint32_t* timeofday, std::function<void(time_t)> set_rtc) {
    const uint32_t shown = utcToLocal(*timeofday) / 60;
    ui->push<TimeEntry>(timeLabel(Text::SYSTEM_TIME_UTC, Text::SYSTEM_TIME), utcToLocal(*timeofday), [ui, timeofday, set_rtc, shown](uint32_t value) {
      // Unchanged, the clock keeps its seconds: set again and again by
      // presses alone it would stand still at the minute.
      if(value / 60 == shown) {
        ui->pop();
        return;
      }
      // The date stays as it is; only the time of day changes. A clock from
      // before 2000 is no date to keep, and the RTC counts from 2000.
      time_t now = time(nullptr);
      if(now < 946684800) now = 946684800;
      // The new time nearest to the clock's, so a clock a minute slow at
      // midnight is not set back a whole day.
      time_t changed = now - now % 86400 + localToUtc(value);
      if(changed - now > 43200) changed -= 86400;
      else if(now - changed > 43200) changed += 86400;
      struct timeval time_now = {changed, 0};
      settimeofday(&time_now, NULL);
      set_rtc(changed);
      *timeofday = localToUtc(value);
      ui->pop();
    });
  }

  void showTimezoneEditor(UserInterface* ui, std::function<void()> done) {
    loadTimezone();
    auto editor = ui->push<FloatInput>(tr(Text::TIMEZONE), offset_minutes, "", MIN_OFFSET_MINUTES, MAX_OFFSET_MINUTES, 15, 0, [ui, done](float value) {
      const int minutes = (int)roundf(value / 15) * 15;
      // Unchanged, nothing is written and no menu rebuilt: a button that
      // presses itself would otherwise do it again and again.
      if(is_set && minutes == offset_minutes) {
        ui->pop();
        return;
      }
      // A write to a full settings partition aborts inside the NVS driver; the
      // offset then holds until the next reboot.
      if(settings().freeEntries() >= 2) {
        settings().setU8(TIMEZONE_NVS_KEY, (uint8_t)(minutes / 15 + TIMEZONE_BIAS));
        settings().commit();
      }
      offset_minutes = minutes;
      is_set = true;
      loaded = true;
      ui->pop();
      done();
    });
    editor->setFormat(&formatTimezone);
  }

}
