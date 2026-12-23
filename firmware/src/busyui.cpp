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
      SemaphoreHandle_t g_lock = nullptr;
      TaskHandle_t g_loop_task = nullptr;
      TaskHandle_t g_net_task = nullptr;
      TaskHandle_t g_keeper = nullptr;

      // Written by the loop task only; the keeper reads them.
      volatile bool g_blocked = false;
      volatile int64_t g_blocked_since = 0;
      uint8_t g_depth = 0;
      bool g_in_ui_loop = false;

      // Written by the network task only; the loop task reads it.
      volatile bool g_net_waiting = false;

      void keeperTask(void*) {
        int64_t last_frame = 0;
        for(;;) {
          vTaskDelay(POLL_TICKS);
          if(!g_blocked || esp_timer_get_time() - g_blocked_since < GRACE_US) {
            continue;
          }
          if(xSemaphoreTake(g_lock, 0) != pdTRUE) {
            continue;
          }
          // Still inside the call: the loop task gives the lock up on the way
          // in and waits for it on the way out.
          if(g_blocked) {
            const int32_t steps = g_take_steps();
            if(steps != 0 || esp_timer_get_time() - last_frame >= FRAME_US) {
              g_ui->busyFrame((int)steps);
              last_frame = esp_timer_get_time();
            }
          }
          xSemaphoreGive(g_lock);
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

      // Longer than a pass of the loop task. A menu flow or a firmware
      // download keeps the lock for minutes, and the network task does not
      // wait that long: the MQTT client and the tunnels have to go on.
      constexpr TickType_t NET_WAIT = pdMS_TO_TICKS(200);

      bool netTake() {
        g_net_waiting = true;
        const bool taken = xSemaphoreTake(g_lock, NET_WAIT) == pdTRUE;
        g_net_waiting = false;
        return taken;
      }
    }

    void begin(UserInterface* ui, int32_t (*take_steps)()) {
      g_ui = ui;
      g_take_steps = take_steps;
      g_lock = xSemaphoreCreateMutex();
      if(g_lock == nullptr) {
        return;
      }
      xSemaphoreTake(g_lock, portMAX_DELAY);
      g_loop_task = xTaskGetCurrentTaskHandle();
      // Beside the loop task, on the core the Wi-Fi does not run on.
      if(xTaskCreatePinnedToCore(keeperTask, "busyui", STACK_BYTES, nullptr, 1, &g_keeper,
                                 ARDUINO_RUNNING_CORE) != pdPASS) {
        g_keeper = nullptr;
        Serial.println("[busyui] task not started");
      }
    }

    void beginNetTask() {
      g_net_task = xTaskGetCurrentTaskHandle();
    }

    bool onNetTask() {
      return g_net_task != nullptr && xTaskGetCurrentTaskHandle() == g_net_task;
    }

    void setInUiLoop(bool in_ui_loop) {
      g_in_ui_loop = in_ui_loop;
    }

    void letNetRun() {
      if(!g_net_waiting) {
        return;
      }
      xSemaphoreGive(g_lock);
      // Long enough for the network task to take it: given back and taken
      // again at once, the lock would mostly stay here.
      vTaskDelay(1);
      xSemaphoreTake(g_lock, portMAX_DELAY);
    }

    bool blockingBegin() {
      if(g_lock == nullptr) {
        return false;
      }
      const TaskHandle_t self = xTaskGetCurrentTaskHandle();
      if(self == g_net_task) {
        if(xSemaphoreGetMutexHolder(g_lock) != self) {
          return false;
        }
        xSemaphoreGive(g_lock);
        return true;
      }
      if(self != g_loop_task || g_in_ui_loop) {
        return false;
      }
      if(g_depth++ == 0) {
        g_blocked_since = esp_timer_get_time();
        g_blocked = true;
        xSemaphoreGive(g_lock);
      }
      return true;
    }

    void blockingEnd() {
      if(onNetTask()) {
        netTake();   // netHolds() says whether it got it back
        return;
      }
      if(--g_depth == 0) {
        xSemaphoreTake(g_lock, portMAX_DELAY);
        g_blocked = false;
      }
    }

    bool holdBegin() {
      return g_lock != nullptr && netTake();
    }

    void holdEnd() {
      if(netHolds()) {
        xSemaphoreGive(g_lock);
      }
    }

    bool netHolds() {
      return g_lock != nullptr && xSemaphoreGetMutexHolder(g_lock) == xTaskGetCurrentTaskHandle();
    }
  }
}
