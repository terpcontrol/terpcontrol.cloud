#pragma once

#include "fridgecloud.h"
#include "fghmi.h"
#include "esp_timer.h"
#include <memory>

namespace fg {

  // Overflow-safe "has this absolute tick deadline passed?" check. A plain
  // `deadline < xTaskGetTickCount()` breaks when the FreeRTOS tick counter
  // wraps (~49.7 days at 1 kHz). The signed modular difference stays correct
  // as long as the deadline is less than ~24 days away.
  inline bool tickPassed(TickType_t deadline) {
    return (int32_t)(xTaskGetTickCount() - deadline) > 0;
  }

  // Seconds since boot, from the 64-bit microsecond timer: it neither wraps
  // (uint32 seconds last 136 years) nor jumps with SNTP or a time set on the
  // device, and it has no midnight.
  inline uint32_t uptimeSeconds() {
    return (uint32_t)(esp_timer_get_time() / 1000000LL);
  }

  // The least rest of a compressor between two runs: the fridge's own, and the
  // dehumidifier a tent controller switches. Kept on uptimeSeconds(), not on
  // the time of day: a stop at 23:59 UTC let the compressor start again at
  // 00:00, when the subtraction wrapped.
  class CompressorRest {
    bool was_on = false;
    // 0 at boot: the full rest runs from the boot. The module cannot tell how
    // long the power was gone, and a reset from a supply dip (POWERON) under a
    // running compressor must not be followed by the same inrush at once.
    uint32_t off_since = 0;

  public:
    // Notes when the compressor went off, whoever switched it. Called at the
    // start and the end of every pass, so the next start of any mode keeps the
    // rest.
    void track(bool on) {
      if(was_on && !on) {
        off_since = uptimeSeconds();
      }
      was_on = on;
    }

    // A running compressor may go on running; a resting one starts only after
    // its rest.
    bool mayRun(bool running, uint32_t rest_seconds) const {
      return running || uptimeSeconds() - off_since > rest_seconds;
    }
  };

  class AutomationController {
  public:
    AutomationController() = default;
    // A controller owns its drivers: a copy would free them in its destructor
    // while the original still uses them. Screens take a pointer.
    AutomationController(const AutomationController&) = delete;
    AutomationController& operator=(const AutomationController&) = delete;
    virtual void init() = 0;
    virtual void loop() = 0;
    virtual void fastloop() = 0;
    virtual void initStatusMenu(UserInterface* ui) = 0;
    virtual void initSettingsMenu(UserInterface* ui) = 0;

    // Whether the device is currently driving a grow light (directly or via
    // a smart socket). The connection-loss reboot watchdog in main.cpp
    // (see rebootwatchdog.h) can optionally be restricted to only reboot
    // while this returns false, so it never interrupts the photoperiod.
    // Controllers without a light output keep the default.
    virtual bool isLightOn() { return false; }

    // Switches the big loads this module drives from its own supply off at once,
    // for radio work that blocks the loop - pairing a camera or a socket. A fridge's
    // compressor, heater and light together with the radio at full
    // power can dip the module's supply until it resets (POWERON).
    // In regulation nothing has to switch them on again: the next loop() pass
    // drives them as it says, minimum off times included. Test mode and MQTT
    // direct control pulse the heater again at once; the other outputs they
    // set stay off until their next command. Types whose outputs
    // draw nothing worth mentioning keep the default.
    virtual void switchLoadsOff() {}

    // Whether a maintenance window holds the regulation, for the status icon
    // every screen shows. Types that know no maintenance keep the default.
    virtual bool maintenanceActive() { return false; }
  };

  std::unique_ptr<AutomationController> createController(Fridgecloud& cloud);


  class TestingController {
  public:
    virtual void init() = 0;
    virtual void loop() = 0;
    virtual void fastloop() = 0;
  };

  std::unique_ptr<TestingController> createTestingController(UserInterface* ui);

}