#include "looptiming.h"

#include <Arduino.h>

#include "busyui.h"

namespace fg {
  namespace looptiming {

    namespace {
      const char* const NAMES[SECTION_COUNT] = {
        "health", "ctrl", "ui", "fast", "wifi", "fgc",
        "ctrl.sensors", "ctrl.status",
        "wifi.server", "wifi.sync", "wifi.report", "wifi.cam", "wifi.aux",
        "fgc.client", "fgc.tunnel", "fgc.log",
      };
      constexpr uint32_t SLOW_PASS_US = 200 * 1000;
      constexpr uint32_t SUMMARY_MS = 60 * 1000;

      uint32_t pass_us_by_section[SECTION_COUNT] = {};
      uint32_t passes = 0, over_50 = 0, over_200 = 0, over_1000 = 0, max_pass_us = 0;
      uint32_t encoder_skips = 0;
      uint32_t summary_at = 0;
    }

    void add(Section section, uint32_t us) {
      pass_us_by_section[section] += us;
    }

    void noteEncoderSkip() {
      ++encoder_skips;
    }

    void passEnd(uint32_t pass_us) {
      ++passes;
      if(pass_us > 50000) ++over_50;
      if(pass_us > 200000) ++over_200;
      if(pass_us > 1000000) ++over_1000;
      if(pass_us > max_pass_us) max_pass_us = pass_us;

      if(pass_us > SLOW_PASS_US) {
        Serial.printf("[loop] slow pass %u ms:", (unsigned)(pass_us / 1000));
        for(uint8_t i = 0; i < SECTION_COUNT; i++) {
          if(pass_us_by_section[i] >= 1000) {
            Serial.printf(" %s=%u", NAMES[i], (unsigned)(pass_us_by_section[i] / 1000));
          }
        }
        Serial.println();
      }
      memset(pass_us_by_section, 0, sizeof(pass_us_by_section));

      if(millis() - summary_at >= SUMMARY_MS) {
        summary_at = millis();
        Serial.printf("[loop] last minute: passes=%u max=%ums >50ms=%u >200ms=%u >1s=%u encoder_skips=%u busyui_stack_free=%u\n",
                      (unsigned)passes, (unsigned)(max_pass_us / 1000), (unsigned)over_50,
                      (unsigned)over_200, (unsigned)over_1000, (unsigned)encoder_skips,
                      (unsigned)busyui::stackHighWater());
        passes = over_50 = over_200 = over_1000 = max_pass_us = encoder_skips = 0;
      }
    }
  }
}
