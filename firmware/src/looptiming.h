#pragma once

#include <stdint.h>
#include <esp_timer.h>

// Where a pass of the loop task spends its time. The knob is read on the loop
// task, so every pass that takes long freezes it; this says which part did.
namespace fg {
  namespace looptiming {

    enum Section : uint8_t {
      HEALTH, CTRL, UI, FAST, WIFI, FGC,
      CTRL_SENSORS, CTRL_STATUS,
      WIFI_SERVER, WIFI_SYNC, WIFI_REPORT, WIFI_CAM, WIFI_AUX,
      FGC_CLIENT, FGC_TUNNEL, FGC_LOG,
      SECTION_COUNT
    };

    void add(Section section, uint32_t us);
    // Ends a pass: logs it when it was slow and keeps the minute's figures.
    void passEnd(uint32_t pass_us);
    void noteEncoderSkip();

    class Scope {
      Section section;
      int64_t start;
    public:
      explicit Scope(Section section) : section(section), start(esp_timer_get_time()) {}
      ~Scope() { add(section, (uint32_t)(esp_timer_get_time() - start)); }
    };
  }
}
