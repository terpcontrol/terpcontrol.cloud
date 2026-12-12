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
#include "automation.h"
#include "rebootwatchdog.h"
#include "language.h"

#include "observeable.h"
#include "ui.h"

#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"
#include "soc/gpio_reg.h"

#include "fghmi.h"
#include "looptiming.h"
#include "busyui.h"
#include <EspMQTTClient.h>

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
static uint32_t encoder_skips = 0;

static void IRAM_ATTR encoderSampleLocked() {
  const uint32_t in = REG_READ(GPIO_IN_REG);
  encoder_code <<= 2;
  if(in & (1UL << ROTB)) encoder_code |= 0x02;
  if(in & (1UL << ROTA)) encoder_code |= 0x01;
  encoder_code &= 0x0f;

  // Both pins changed since the last sample: a state went by unseen.
  if(((encoder_code ^ (encoder_code >> 2)) & 0x03) == 0x03) {
    ++encoder_skips;
  }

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
  const uint32_t skips = encoder_skips;
  encoder_skips = 0;
  portEXIT_CRITICAL(&encoder_mux);
  for(uint32_t i = 0; i < skips; i++) fg::looptiming::noteEncoderSkip();
  return steps;
}

static TimerHandle_t hold_timer = NULL;
static TickType_t ui_action_delay = 0;
static bool btn_down = false;

void holdTimeout(void* unused) {
  hold_timer = NULL;
  ui.hold();
}

void IRAM_ATTR isr2() {
  if(ui_action_delay < xTaskGetTickCount()) {
    auto btn = digitalRead(BTN);
    if(btn == 0 && !btn_down) {
      if(!hold_timer) {
        hold_timer = xTimerCreate("", HOLD_TIMEOUT, false, 0, &holdTimeout);
        xTimerStart(hold_timer, 0);
        btn_down = true;
      }
    }

    else if(btn == 1 && btn_down) {
      if(hold_timer) {
        xTimerDelete(hold_timer, 0);
        hold_timer = NULL;
        ui.enter();
        ui_action_delay = xTaskGetTickCount() + 10;
        btn_down = false;
      }
      if(btn_down) {
        ui_action_delay = xTaskGetTickCount() + 10;
        btn_down = false;
      }
    }
  }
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
  wifiSetUserInterface(&ui);

  languageLoad();
  control->initStatusMenu(&ui);

  initializeWifi();
  if(!wifiIsConfigured() && !languageIsSet()) {
    showLanguagePrompt(&ui);
  }
  fgc.init();
  fgc.connect();

  pinMode(ROTA, INPUT_PULLUP);
  pinMode(ROTB, INPUT_PULLUP);
  pinMode(BTN, INPUT_PULLUP);

  attachInterrupt(BTN, isr2, CHANGE);
  attachInterrupt(ROTA, encoderIsr, CHANGE);
  attachInterrupt(ROTB, encoderIsr, CHANGE);

  // From here on the screens belong to this task, except while it waits on
  // the network (busyui.h).
  fg::busyui::begin(&ui, &encoderTakeSteps);
  EspMQTTClient::setBlockingHook(&fg::busyui::mqttPublishHook);

  // Task watchdog. The 25s value used previously was too tight: on
  // Arduino-ESP32 the WiFiClient::write() retry loop is hardcoded to up to
  // 10 * 1s (WIFI_CLIENT_MAX_WRITE_RETRY) when the LWIP send buffer is
  // full, and one MQTT publish issues several writes. The TCP-connect path
  // (PubSubClient/HTTPClient) can also block for several seconds. Sizing
  // the WDT at 60s gives ~2x headroom over the worst-case bounded blocking
  // calls while still catching genuine hangs.
  esp_task_wdt_init(60, true); //enable panic so ESP32 restarts
  esp_task_wdt_add(NULL); //add current thread to WDT watch


}

// This function is called once everything is connected (Wifi and MQTT)
// WARNING : YOU MUST IMPLEMENT IT IF YOU USE EspMQTTClient
void onConnectionEstablished()
{
  Serial.println("onConnectionEstablished");
}

void loop()
{
  using fg::looptiming::Scope;
  const int64_t pass_start = esp_timer_get_time();
  static TickType_t last_controll_tick = 0;
  static TickType_t last_ui_tick = 0;
  static TickType_t last_health_tick = 0;
  static bool last_wifi_connected = wifiIsConnected();

  bool wifi_connected = wifiIsConnected();
  if(wifi_connected != last_wifi_connected) {
    Serial.printf("[wifi] state changed: %s\n", wifi_connected ? "connected" : "disconnected");
    fgc.resetConnection();
    last_wifi_connected = wifi_connected;
  }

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
    Scope scope(fg::looptiming::HEALTH);
    last_health_tick = xTaskGetTickCount();
    int8_t rssi = WiFi.isConnected() ? WiFi.RSSI() : 0;
    uint32_t free = ESP.getFreeHeap();
    uint32_t largest = ESP.getMaxAllocHeap();
    Serial.printf("[health] uptime=%lus free=%u largest=%u min_free=%u rssi=%d reset=%s\n",
                  (unsigned long)(millis() / 1000),
                  (unsigned)free,
                  (unsigned)largest,
                  (unsigned)ESP.getMinFreeHeap(),
                  (int)rssi,
                  resetReasonStr(g_last_reset_reason));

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
    Scope scope(fg::looptiming::CTRL);
    control->loop();
  }

  if(const int32_t steps = encoderTakeSteps()) {
    ui.step(steps);
  }

  if((xTaskGetTickCount() - last_ui_tick) > UI_TICK_INTERVAL) {
    last_ui_tick = xTaskGetTickCount();
    Scope scope(fg::looptiming::UI);
    fg::busyui::setInUiLoop(true);
    ui.loop();
    ui.cleanup();
    fg::busyui::setInUiLoop(false);
    //updateWifiUi(&ui);
  }

  {
    Scope scope(fg::looptiming::FAST);
    control->fastloop();
  }
  {
    Scope scope(fg::looptiming::WIFI);
    wifiTick();
  }
  {
    Scope scope(fg::looptiming::FGC);
    fgc.loop();
  }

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

  esp_task_wdt_reset();
  fg::looptiming::passEnd((uint32_t)(esp_timer_get_time() - pass_start));

  if(Serial.available()) {
    if(Serial.read() == 'r') {
      // Serial.println("factory reset");
      // resetCredentials();
      ESP.restart();
    }
  }
}
