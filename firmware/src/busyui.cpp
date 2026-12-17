#include "busyui.h"

#include <Arduino.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include "fghmi.h"

namespace fg {
  namespace busyui {

    namespace {
      // A call shorter than a ui tick is left to the loop: the keeper starts
      // drawing only once the display would visibly have stood still.
      constexpr int64_t GRACE_US = 100 * 1000;
      constexpr int64_t FRAME_US = 100 * 1000;
      constexpr TickType_t POLL_TICKS = pdMS_TO_TICKS(20);
      // Every screen draws on it, menu row values and the header's status
      // included; development builds log the lowest headroom
      // (docs/knowledge/firmware.md, "The knob and the loop task").
      constexpr uint32_t STACK_BYTES = 6144;

      UserInterface* g_ui = nullptr;
      int32_t (*g_take_steps)() = nullptr;
      SemaphoreHandle_t g_screens = nullptr;
      TaskHandle_t g_loop_task = nullptr;
      TaskHandle_t g_keeper = nullptr;

      // Written by the loop task only; the keeper reads them.
      volatile bool g_blocked = false;
      volatile int64_t g_blocked_since = 0;
      uint8_t g_depth = 0;
      bool g_in_ui_loop = false;

      void keeperTask(void*) {
        int64_t last_frame = 0;
        for(;;) {
          vTaskDelay(POLL_TICKS);
          if(!g_blocked || esp_timer_get_time() - g_blocked_since < GRACE_US) {
            continue;
          }
          if(xSemaphoreTake(g_screens, 0) != pdTRUE) {
            continue;
          }
          // Still inside the call: the loop task gives the screens up on the
          // way in and waits for them on the way out.
          if(g_blocked) {
            const int32_t steps = g_take_steps();
            if(steps != 0 || esp_timer_get_time() - last_frame >= FRAME_US) {
              g_ui->busyFrame((int)steps);
              last_frame = esp_timer_get_time();
            }
          }
          xSemaphoreGive(g_screens);
#ifdef SERIAL_CONSOLE
          // Development builds say how close the keeper came to its limit.
          static UBaseType_t lowest = UINT32_MAX;
          const UBaseType_t left = uxTaskGetStackHighWaterMark(nullptr);
          if(left < lowest) {
            lowest = left;
            Serial.printf("[busyui] stack left: %u bytes\n", (unsigned)left);
          }
#endif
        }
      }
    }

    void begin(UserInterface* ui, int32_t (*take_steps)()) {
      g_ui = ui;
      g_take_steps = take_steps;
      g_screens = xSemaphoreCreateMutex();
      if(g_screens == nullptr) {
        return;
      }
      xSemaphoreTake(g_screens, portMAX_DELAY);
      g_loop_task = xTaskGetCurrentTaskHandle();
      // Beside the loop task, on the core the Wi-Fi does not run on.
      if(xTaskCreatePinnedToCore(keeperTask, "busyui", STACK_BYTES, nullptr, 1, &g_keeper,
                                 ARDUINO_RUNNING_CORE) != pdPASS) {
        g_keeper = nullptr;
        Serial.println("[busyui] task not started");
      }
    }

    void setInUiLoop(bool in_ui_loop) {
      g_in_ui_loop = in_ui_loop;
    }

    bool blockingBegin() {
      if(g_keeper == nullptr || g_in_ui_loop || xTaskGetCurrentTaskHandle() != g_loop_task) {
        return false;
      }
      if(g_depth++ == 0) {
        g_blocked_since = esp_timer_get_time();
        g_blocked = true;
        xSemaphoreGive(g_screens);
      }
      return true;
    }

    void blockingEnd() {
      if(--g_depth == 0) {
        xSemaphoreTake(g_screens, portMAX_DELAY);
        g_blocked = false;
      }
    }

    void mqttPublishHook(bool entering) {
      // A publish never runs inside another, so one flag is enough.
      static bool marked = false;
      if(entering) {
        marked = blockingBegin();
      }
      else if(marked) {
        marked = false;
        blockingEnd();
      }
    }
  }
}
