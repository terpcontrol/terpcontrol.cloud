#include "busyui.h"

#include <Arduino.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>
#include <esp_task_wdt.h>

#include "fghmi.h"

namespace fg {
  namespace busyui {

    namespace {
      // A call shorter than a ui tick is left to the loop: the keeper starts
      // drawing only once the display would visibly have stood still.
      constexpr int64_t GRACE_US = 100 * 1000;
      constexpr int64_t FRAME_US = 100 * 1000;
      constexpr TickType_t POLL_TICKS = pdMS_TO_TICKS(20);
      // On the development fridge, drawing its screens left ~1.6 KB of this
      // untouched (uxTaskGetStackHighWaterMark, 2026-12-12).
      constexpr uint32_t STACK_BYTES = 4096;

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
        }
      }

      // Up to `timeout`, or for good. A menu flow holds the lock for as long
      // as it runs, minutes when a socket is paired, so waiting for good feeds
      // the network task's watchdog.
      bool netTake(TickType_t timeout) {
        const bool forever = timeout == portMAX_DELAY;
        g_net_waiting = true;
        bool taken = xSemaphoreTake(g_lock, forever ? pdMS_TO_TICKS(1000) : timeout) == pdTRUE;
        while(!taken && forever) {
          esp_task_wdt_reset();
          taken = xSemaphoreTake(g_lock, pdMS_TO_TICKS(1000)) == pdTRUE;
        }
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
        netTake(portMAX_DELAY);
        return;
      }
      if(--g_depth == 0) {
        xSemaphoreTake(g_lock, portMAX_DELAY);
        g_blocked = false;
      }
    }

    bool holdBegin() {
      // A pass of the loop task is shorter; a menu flow is not worth waiting for.
      return g_lock != nullptr && netTake(pdMS_TO_TICKS(200));
    }

    void holdEnd() {
      xSemaphoreGive(g_lock);
    }
  }
}
