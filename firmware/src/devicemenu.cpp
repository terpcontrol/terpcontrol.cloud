#include "devicemenu.h"

#include <sys/time.h>

#include "devicetime.h"
#include "language.h"
#include "rebootwatchdog.h"
#include "wifi.h"

namespace fg {

  namespace {
    constexpr uint32_t DAY = 24 * 60 * 60;

    // How many whole seconds of a day the comparisons in the controllers'
    // checkDayCycle() call day; the same reading as daySecondsOf in
    // shared-types (v1/day-night.ts).
    uint32_t litSecondsOf(uint32_t day, uint32_t night) {
      if(day == night) return 0;
      if(day < night) {
        const uint32_t end = night - 1 < DAY - 1 ? night - 1 : DAY - 1;
        return end > day ? end - day : 0;
      }
      return (day < DAY - 1 ? DAY - 1 - day : 0) + (night < DAY ? night : DAY);
    }
  }

  void formatLightWindow(uint32_t day, uint32_t night, char* buf, size_t size) {
    const uint32_t lit = litSecondsOf(day, night);
    if(lit >= DAY - 2 || lit == 0) {
      snprintf(buf, size, "%s h", lit ? "24" : "0");
      return;
    }
    const uint32_t on = utcToLocal(day);
    // The cloud writes a light out at midnight UTC as 23:59:59 (lightWindowTimes).
    uint32_t off = utcToLocal(night == DAY - 1 ? 0 : night);
    if(off == 0) off = DAY;
    if(on % 3600 == 0 && off % 3600 == 0) {
      snprintf(buf, size, "%02u" L_dash "%02u%s", (unsigned)(on / 3600), (unsigned)(off / 3600),
               tr(timezoneIsSet() ? Text::CLOCK_SUFFIX : Text::UTC_SUFFIX));
    }
    else {
      snprintf(buf, size, "%02u:%02u" L_dash "%02u:%02u", (unsigned)(on / 3600), (unsigned)(on % 3600 / 60),
               (unsigned)(off / 3600), (unsigned)(off % 3600 / 60));
    }
  }

  void editLightWindow(UserInterface* ui, uint32_t* day_setting, uint32_t* night_setting, std::function<void()> save) {
    const uint32_t day = *day_setting, night = *night_setting;
    uint32_t on, off;
    if(day >= DAY && night >= DAY) {
      on = night % DAY;
      off = on;
    }
    else {
      on = day % DAY;
      off = night == DAY - 1 ? 0 : night % DAY;
    }
    const uint32_t shown_on = utcToLocal(on) / 60, shown_off = utcToLocal(off) / 60;
    ui->push<TimeEntry>(timeLabel(Text::DAYRISE_UTC, Text::DAYRISE), utcToLocal(on), [ui, day_setting, night_setting, save, off, shown_on, shown_off](uint32_t first) {
      ui->pop();
      ui->push<TimeEntry>(timeLabel(Text::NIGHTFALL_UTC, Text::NIGHTFALL), utcToLocal(off), [ui, day_setting, night_setting, save, first, shown_on, shown_off](uint32_t second) {
        ui->pop();
        if(first / 60 == shown_on && second / 60 == shown_off) {
          return;
        }
        *day_setting = localToUtc(first);
        // Out at midnight UTC is 23:59:59, as the cloud writes it: at 0 the
        // evening ramp would run all day (lightWindowTimes in shared-types).
        const uint32_t night = localToUtc(second);
        *night_setting = night == 0 && *day_setting != 0 ? DAY - 1 : night;
        save();
      });
    });
  }

  void editWorkMode(UserInterface* ui, const String& current, const char* const* modes, const Text* names, size_t count,
                    std::function<void(const char*)> save) {
    uint32_t shown = 0;
    bool known = false;
    std::vector<std::string> labels;
    for(size_t i = 0; i < count; i++) {
      if(current == modes[i]) {
        shown = i;
        known = true;
      }
      labels.push_back(tr(names[i]));
    }
    // Its own pointer for the callback: only a press without a turn keeps the mode.
    auto picker = std::make_shared<SelectInput*>(nullptr);
    *picker = ui->push<SelectInput>(tr(Text::CONTROL_MODE), shown, labels, [ui, modes, save, known, picker](uint32_t selected) {
      if(!known && !(*picker)->changed) {
        ui->pop();
        return;
      }
      save(modes[selected]);
    });
    if(!known) (*picker)->markCurrent(false);
  }

  void formatDayNightTargets(char* buf, size_t size, const float* temperature, const float* humidity) {
    char part[16];
    buf[0] = 0;
    if(temperature) {
      formatWithUnit(buf, size, *temperature, 0, "C");
    }
    if(humidity) {
      formatWithUnit(part, sizeof(part), *humidity, 0, "%");
      const size_t length = strlen(buf);
      snprintf(buf + length, size - length, "%s%s", length ? " " L_dot " " : "", part);
    }
  }

  void editDayNightTargets(UserInterface* ui, bool day, float* temperature, float* humidity, std::function<void()> save) {
    auto edit_humidity = [ui, day, humidity, save]() {
      ui->push<FloatInput>(tr(day ? Text::DAY_HUMIDITY : Text::NIGHT_HUMIDITY), *humidity, "%", 0, 100, 1, 0, [ui, humidity, save](float value) {
        *humidity = value;
        save();
        ui->pop();
      });
    };

    if(temperature) {
      ui->push<FloatInput>(tr(day ? Text::DAY_TEMPERATURE : Text::NIGHT_TEMPERATURE), *temperature, "C", 0, 40, 1, 0, [ui, temperature, humidity, save, edit_humidity](float value) {
        *temperature = value;
        save();
        ui->pop();
        if(humidity) edit_humidity();
      });
    }
    else if(humidity) {
      edit_humidity();
    }
  }

  void showDeviceSystemMenu(UserInterface* ui, Fridgecloud* cloud, uint32_t* timeofday,
                            std::function<void(time_t)> set_rtc, std::function<void()> rebuild_menu) {
    auto menu = ui->push<SelectMenu>(tr(Text::SYSTEM));
    menu->addBack(ui);

    menu->addOption(tr(Text::WIFI), [ui, cloud]() {
      showWifiUi(ui, cloud, false);
    }, [](char* buf, size_t size) {
      snprintf(buf, size, "%s", tr(!wifiIsConfigured() ? Text::OFF : wifiIsConnected() ? Text::CONNECTED : Text::OFFLINE));
    });

    menu->addOption(timeLabel(Text::SYSTEM_TIME_UTC, Text::SYSTEM_TIME), [ui, timeofday, set_rtc]() {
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
    }, [timeofday](char* buf, size_t size) { formatTimeOfDay(buf, size, utcToLocal(*timeofday)); });

    // Only for a device run without WiFi: a connected one has the cloud keep its
    // times on the wall clock, summer time included (docs/adr/0005).
    if(!wifiIsConfigured()) menu->addOption(tr(Text::TIMEZONE), [ui, cloud, timeofday, set_rtc, rebuild_menu]() {
      // WiFi set up from this menu since: the row no longer applies.
      if(wifiIsConfigured()) {
        ui->pop();
        showDeviceSystemMenu(ui, cloud, timeofday, set_rtc, rebuild_menu);
        return;
      }
      // The labels of every time change with it ("Uhrzeit (UTC)" becomes "Uhrzeit").
      showTimezoneEditor(ui, [ui, cloud, timeofday, set_rtc, rebuild_menu]() {
        ui->pop();
        showDeviceSystemMenu(ui, cloud, timeofday, set_rtc, rebuild_menu);
      });
    }, [](char* buf, size_t size) { formatTimezone(timezoneOffsetMinutes(), buf, size); });

    menu->addOption(tr(Text::LANGUAGE), [ui, cloud, timeofday, set_rtc, rebuild_menu]() {
      // Menus copy their labels: the ones underneath are built anew.
      showLanguageEditor(ui, [ui, cloud, timeofday, set_rtc, rebuild_menu]() {
        ui->pop();
        ui->pop();
        rebuild_menu();
        showDeviceSystemMenu(ui, cloud, timeofday, set_rtc, rebuild_menu);
      });
    }, [](char* buf, size_t size) { snprintf(buf, size, "%s", languageName()); });

    menu->addOption(tr(Text::REBOOT), [ui]() {
      ui->push<TextDisplay>(tr(Text::REBOOTING), 1, []() {
        ESP.restart();
      }, 1500);
    });

    menu->addOption(tr(Text::CONN_LOSS_REBOOT), [ui]() {
      showRebootWatchdogUi(ui);
    });
  }

}
