#include <Ticker.h>
#include <ArduinoJson.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <esp_bt.h>
#include <WiFi.h>
#include "soc/rtc_wdt.h"

#include "Wire.h"
#include "fridgecloud.h"
#include "wifi.h"
#include "terpcam.h"
#include "automation.h"
#include "rebootwatchdog.h"
#include "language.h"

#include "observeable.h"
#include "ui.h"

#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"
#include "soc/gpio_reg.h"

#include "fghmi.h"
#ifdef SERIAL_CONSOLE
#include "serialconsole.h"
#endif
#include "busyui.h"

void automationTick();

std::unique_ptr<fg::AutomationController> control;
fg::UserInterface ui;
fg::Fridgecloud fgc(ui);

// Returns a short human-readable string for esp_reset_reason() so we can log
// *why* the device rebooted (panic, task-watchdog, brownout, ...). Knowing the
// cause is critical when debugging field reboots on devices with bad uplinks.
static const char* resetReasonStr(esp_reset_reason_t r) {
  switch(r) {
    case ESP_RST_POWERON:   return "POWERON";
    case ESP_RST_EXT:       return "EXT";
    case ESP_RST_SW:        return "SW";
    case ESP_RST_PANIC:     return "PANIC";
    case ESP_RST_INT_WDT:   return "INT_WDT";
    case ESP_RST_TASK_WDT:  return "TASK_WDT";
    case ESP_RST_WDT:       return "WDT";
    case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
    case ESP_RST_BROWNOUT:  return "BROWNOUT";
    case ESP_RST_SDIO:      return "SDIO";
    default:                return "UNKNOWN";
  }
}

// Last reset reason captured during setup() so we can publish it as part of
// the health log once MQTT is up.
static esp_reset_reason_t g_last_reset_reason = ESP_RST_UNKNOWN;

#define ROTA 27
#define ROTB 14
#define BTN 25

// #define ROTA 18
// #define ROTB 19
// #define BTN 5

#define HOLD_TIMEOUT 1000

static constexpr TickType_t CONTROL_TICK_INTERVAL = 1 * configTICK_RATE_HZ;
static constexpr TickType_t UI_TICK_INTERVAL = configTICK_RATE_HZ / 10;


// Everything that waits on the network in the normal run of things - the MQTT
// client, every publish, the tunnels, the smart sockets' HTTP - runs on this
// task, so a broker or a socket that does not answer holds up neither the
// regulation nor the display. Menu flows and cloud commands still run on the
// loop task (busyui.h).
//
// Not pinned, like the MQTT connection attempt: a task pinned to the loop's
// core is freed only by that core's idle task, which the never-blocking loop
// task rarely lets run.
static constexpr uint32_t NET_TASK_STACK = 6144;
static constexpr TickType_t SOCKET_TICK_INTERVAL = pdMS_TO_TICKS(50);
static TaskHandle_t net_task = nullptr;

static void netTask(void*) {
  esp_task_wdt_add(NULL);
  fg::busyui::beginNetTask();
  TickType_t next_socket_tick = 0;
  for(;;) {
    fgc.netLoop();
    if((int32_t)(xTaskGetTickCount() - next_socket_tick) >= 0 && wifiNetTickWanted()) {
      next_socket_tick = xTaskGetTickCount() + SOCKET_TICK_INTERVAL;
      // Each try waits up to 200 ms for the lock. While the loop task keeps it
      // (a menu flow, a download) trying every 50 ms would leave the MQTT
      // client a few passes a second, so the next try waits a second.
      bool done = false;
      if(fg::busyui::Hold hold{}) {
        done = wifiNetTick();
      }
      if(!done) {
        next_socket_tick = xTaskGetTickCount() + pdMS_TO_TICKS(1000);
      }
    }
    esp_task_wdt_reset();
    vTaskDelay(1);
  }
}


// The knob, read by interrupt.
//
// It used to be sampled once per pass of loop(), so every pass that blocked -
// an MQTT publish on a congested uplink, a smart socket that answers slowly -
// froze the knob for as long, and the quadrature states it missed meanwhile
// were steps lost. Now both pins interrupt on every edge and the decoder runs
// in the interrupt: a blocked loop only delays when the steps are shown, never
// loses them. loop() samples the pins as well, which recovers a state should
// an edge interrupt ever be missed; a repeated state is ignored.
//
// The decoder is John Main's (best-microcontroller-projects.com): a transition
// table that drops the invalid ones a bouncing contact makes, and a step only
// on the whole sequence of one detent. It runs in IRAM with its table in DRAM,
// because the GPIO interrupt also runs while the flash cache is off.
static DRAM_ATTR const int8_t ROT_ENC_TABLE[16] = {0,1,1,0,1,0,0,1,1,0,0,1,0,1,1,0};
static portMUX_TYPE encoder_mux = portMUX_INITIALIZER_UNLOCKED;
static uint8_t encoder_code = 0;
static uint16_t encoder_store = 0;
static int32_t encoder_steps = 0;

static void IRAM_ATTR encoderSampleLocked() {
  const uint32_t in = REG_READ(GPIO_IN_REG);
  encoder_code <<= 2;
  if(in & (1UL << ROTB)) encoder_code |= 0x02;
  if(in & (1UL << ROTA)) encoder_code |= 0x01;
  encoder_code &= 0x0f;

  if(ROT_ENC_TABLE[encoder_code]) {
    encoder_store <<= 4;
    encoder_store |= encoder_code;
    if((encoder_store & 0xff) == 0x2b) --encoder_steps;
    else if((encoder_store & 0xff) == 0x17) ++encoder_steps;
  }
}

static void IRAM_ATTR encoderIsr() {
  portENTER_CRITICAL_ISR(&encoder_mux);
  encoderSampleLocked();
  portEXIT_CRITICAL_ISR(&encoder_mux);
}

// Samples the pins once more and hands over the steps counted since the last
// call, positive turning right.
static int32_t encoderTakeSteps() {
  portENTER_CRITICAL(&encoder_mux);
  encoderSampleLocked();
  const int32_t steps = encoder_steps;
  encoder_steps = 0;
  portEXIT_CRITICAL(&encoder_mux);
  return steps;
}

// The button is read by an interrupt, and an interrupt may only use the
// FromISR calls of FreeRTOS. The hold timer is made once, in setup(), and the
// interrupt only starts and stops it. Press and hold are decided under one
// lock, so a release just as the hold runs out is either the click or the
// hold, never both and never neither.
static TimerHandle_t hold_timer = NULL;
static portMUX_TYPE btn_mux = portMUX_INITIALIZER_UNLOCKED;
static volatile TickType_t released_at = 0;
static volatile bool debouncing = false;
static volatile bool btn_down = false;
static volatile bool hold_fired = false;

void holdTimeout(TimerHandle_t) {
  portENTER_CRITICAL(&btn_mux);
  const bool fire = btn_down;   // false: let go just as it ran out
  if(fire) hold_fired = true;
  portEXIT_CRITICAL(&btn_mux);
  if(fire) ui.hold();
}

void IRAM_ATTR isr2() {
  const TickType_t now = xTaskGetTickCountFromISR();
  // Elapsed ticks, unsigned: right across the tick counter's wrap and after
  // any time without a press.
  if(debouncing) {
    if((TickType_t)(now - released_at) < 10) return;   // still bouncing
    debouncing = false;
  }
  BaseType_t woken = pdFALSE;
  const int btn = digitalRead(BTN);
  bool pressed = false, released = false, click = false;
  portENTER_CRITICAL_ISR(&btn_mux);
  if(btn == 0 && !btn_down) {
    btn_down = true;
    hold_fired = false;
    pressed = true;
  }
  else if(btn == 1 && btn_down) {
    btn_down = false;
    click = !hold_fired;   // a hold has had its action already
    released = true;
    released_at = now;
    debouncing = true;
  }
  portEXIT_CRITICAL_ISR(&btn_mux);
  // The timer calls outside the lock: they take the timer queue's own.
  if(pressed) xTimerResetFromISR(hold_timer, &woken);   // starts it
  if(released) xTimerStopFromISR(hold_timer, &woken);
  if(click) ui.enter();
  if(woken) portYIELD_FROM_ISR();
}



void setup()
{
  using namespace fg;

  //Wire.setTimeout(10);

  Serial.begin(115200);
  while (!Serial);

  // We never init the Bluetooth controller, but the precompiled arduino-esp32
  // framework still reserves the controller's RAM. Releasing it here gives the
  // app ~60 KB of additional heap to work with on the ESP32. Must be called
  // before any code that might init BT (we never do, but be defensive).
  esp_bt_controller_mem_release(ESP_BT_MODE_BTDM);

  // Capture and print the reason for the previous reboot. This is the single
  // most useful piece of diagnostic information when chasing field reboots:
  // TASK_WDT means a stuck loop, PANIC means a crash/abort, BROWNOUT means
  // a power-supply dip (very common on devices with a bad uplink where the
  // radio TX power spikes draw current the supply can't deliver), POWERON
  // means the device actually lost power.
  g_last_reset_reason = esp_reset_reason();
  Serial.printf("[boot] reset_reason=%s (%d)\n", resetReasonStr(g_last_reset_reason),
                (int)g_last_reset_reason);
  Serial.printf("[boot] heap free=%u largest_block=%u min_free=%u\n",
                (unsigned)ESP.getFreeHeap(),
                (unsigned)ESP.getMaxAllocHeap(),
                (unsigned)ESP.getMinFreeHeap());


  control = createController(fgc);
  control->init();

  ui.init();
  fg::UserInterface::status_provider = []() -> uint8_t {
    uint8_t status = 0;
    if(wifiIsConfigured()) status |= fg::STATUS_WIFI_CONFIGURED;
    if(wifiIsConnected()) status |= fg::STATUS_WIFI;
    if(fgc.isConnected()) status |= fg::STATUS_CLOUD;
    if(control->maintenanceActive()) status |= fg::STATUS_MAINTENANCE;
    return status;
  };
  wifiSetUserInterface(&ui);
  wifiSetLoadsOffHook([]() { control->switchLoadsOff(); });

  languageLoad();
  control->initStatusMenu(&ui);

  initializeWifi();
  if(!wifiIsConfigured() && !languageIsSet()) {
    showLanguagePrompt(&ui);
  }
  fgc.init();
  fg::terpCamRelayGuardInit(g_last_reset_reason);
  fgc.connect();

  pinMode(ROTA, INPUT_PULLUP);
  pinMode(ROTB, INPUT_PULLUP);
  pinMode(BTN, INPUT_PULLUP);

  hold_timer = xTimerCreate("btnhold", HOLD_TIMEOUT, pdFALSE, nullptr, &holdTimeout);
  attachInterrupt(BTN, isr2, CHANGE);
  attachInterrupt(ROTA, encoderIsr, CHANGE);
  attachInterrupt(ROTB, encoderIsr, CHANGE);

  // From here on the screens belong to this task, except while it waits on
  // the network (busyui.h).
  fg::busyui::begin(&ui, &encoderTakeSteps);

  // Task watchdog. The 25s value used previously was too tight: on
  // Arduino-ESP32 the WiFiClient::write() retry loop is hardcoded to up to
  // 10 * 1s (WIFI_CLIENT_MAX_WRITE_RETRY) when the LWIP send buffer is
  // full, and one MQTT publish issues several writes. The TCP-connect path
  // (PubSubClient/HTTPClient) can also block for several seconds. Sizing
  // the WDT at 60s gives ~2x headroom over the worst-case bounded blocking
  // calls while still catching genuine hangs.
  esp_task_wdt_init(60, true); //enable panic so ESP32 restarts
  esp_task_wdt_add(NULL); //add current thread to WDT watch

  if(xTaskCreate(netTask, "net", NET_TASK_STACK, nullptr, 1, &net_task) != pdPASS) {
    Serial.println("[boot] network task not started, restarting");
    Serial.flush();
    ESP.restart();
  }

}

// This function is called once everything is connected (Wifi and MQTT)
// WARNING : YOU MUST IMPLEMENT IT IF YOU USE EspMQTTClient
void onConnectionEstablished()
{
  Serial.println("onConnectionEstablished");
}

void loop()
{
  static TickType_t last_controll_tick = 0;
  static TickType_t last_ui_tick = 0;
  static TickType_t last_health_tick = 0;

  static constexpr TickType_t HEALTH_TICK_INTERVAL = 60 * configTICK_RATE_HZ;
  static constexpr uint32_t LOW_LARGEST_BLOCK_THRESHOLD = 25000;
  // Match the httpGet skip threshold so that whenever outgoing HTTP is being
  // refused for low heap, the streak counter accumulates and we eventually
  // reboot — instead of leaving the device unable to control its outputs
  // for sustained periods.
  static constexpr uint32_t LOW_FREE_HEAP_THRESHOLD = HTTP_MIN_FREE_HEAP;
  static constexpr uint32_t LOW_HEAP_RESTART_TICKS = 3;
  static uint32_t low_heap_ticks = 0;
  if((xTaskGetTickCount() - last_health_tick) > HEALTH_TICK_INTERVAL) {
    last_health_tick = xTaskGetTickCount();
    int8_t rssi = WiFi.isConnected() ? WiFi.RSSI() : 0;
    uint32_t free = ESP.getFreeHeap();
    uint32_t largest = ESP.getMaxAllocHeap();
    Serial.printf("[health] uptime=%lus free=%u largest=%u min_free=%u rssi=%d reset=%s net_stack_free=%u\n",
                  (unsigned long)(millis() / 1000),
                  (unsigned)free,
                  (unsigned)largest,
                  (unsigned)ESP.getMinFreeHeap(),
                  (int)rssi,
                  resetReasonStr(g_last_reset_reason),
                  (unsigned)uxTaskGetStackHighWaterMark(net_task));

    if(free < LOW_FREE_HEAP_THRESHOLD || largest < LOW_LARGEST_BLOCK_THRESHOLD) {
      ++low_heap_ticks;
      Serial.printf("[health] low heap streak=%u/%u\n",
                    (unsigned)low_heap_ticks,
                    (unsigned)LOW_HEAP_RESTART_TICKS);
      if(low_heap_ticks >= LOW_HEAP_RESTART_TICKS) {
        Serial.println("[health] sustained low heap, restarting to recover");
        Serial.flush();
        ESP.restart();
      }
    }
    else {
      low_heap_ticks = 0;
    }
  }

  if((xTaskGetTickCount() - last_controll_tick) > CONTROL_TICK_INTERVAL) {
    last_controll_tick = xTaskGetTickCount();
    control->loop();
  }

  if(const int32_t steps = encoderTakeSteps()) {
    ui.step(steps);
  }

  if((xTaskGetTickCount() - last_ui_tick) > UI_TICK_INTERVAL) {
    last_ui_tick = xTaskGetTickCount();
    fg::busyui::setInUiLoop(true);
#ifdef SERIAL_CONSOLE
    fg::console::beforeUiLoop(ui);
#endif
    ui.loop();
#ifdef SERIAL_CONSOLE
    fg::console::afterUiLoop(ui);
#endif
    ui.cleanup();
    fg::busyui::setInUiLoop(false);
    //updateWifiUi(&ui);
  }

  control->fastloop();
  wifiTick();
  fgc.dispatch();

  // Daily recovery reboot. The MQTT client retries for as long as the cloud
  // stays away, so this is only the backstop for what a retry cannot mend.
  // If the cloud is still unreachable a full day later, one reboot per day
  // (toggleable in the device menu, by default only while the light is off).
  // Each reboot restarts the 24 h timer, so a permanent outage never becomes
  // a reboot loop. Not without WiFi credentials: no reboot can connect a
  // device that has no network.
  {
    static constexpr TickType_t DAILY_RECOVERY_WATCHDOG_TICKS = 24UL * 60 * 60 * configTICK_RATE_HZ;
    static TickType_t last_connected_tick = xTaskGetTickCount();
    if(fgc.isConnected()) {
      last_connected_tick = xTaskGetTickCount();
    }

    if(fg::rebootWatchdogDailyEnabled() && wifiIsConfigured() &&
       (xTaskGetTickCount() - last_connected_tick) > DAILY_RECOVERY_WATCHDOG_TICKS &&
       (!fg::rebootWatchdogDailyLightsOffOnly() || !control->isLightOn())) {
      Serial.println("[watchdog] no cloud connection for 24 h, daily recovery reboot");
      Serial.flush();
      ESP.restart();
    }
  }

  fg::busyui::letNetRun();
  esp_task_wdt_reset();

#ifdef SERIAL_CONSOLE
  // Reads the screen and turns the knob for whoever is on the USB port (a
  // development build with FW_SERIAL_CONSOLE=1); a line starting with 'r'
  // restarts.
  fg::console::readSerial();
#else
  if(Serial.available()) {
    if(Serial.read() == 'r') {
      // Serial.println("factory reset");
      // resetCredentials();
      ESP.restart();
    }
  }
#endif
}
