#include "light.h"
#include "dashboard.h"
#include "grow.h"
#include "growui.h"
#include "wifi.h"
#include "language.h"
#include <MCP7940.h>

#include <sstream>

MCP7940_Class MCP7940;
char          inputBuffer[32];


namespace fg {


  static uint32_t rpm = 0;

  static void IRAM_ATTR rpm_counter() {
    rpm++;
  }

  std::unique_ptr<AutomationController> createController(Fridgecloud& cloud) {
    return std::unique_ptr<AutomationController>(new LightController(cloud));
  }

  LightController::LightController(Fridgecloud& cloud) :cloud(cloud), out_light(PIN_LIGHT, 0) {}

  void LightController::updateSensors() {

    float temperature, humidity;

    uint8_t tries = 0;
    for(; tries < 10; tries++) {
      if (sht.readSample()) {
        temperature = sht.getTemperature();
        humidity = sht.getHumidity();
        break;
      }
    }
    if(tries >= 10) {
      // Until the failsafe the last good reading stands, as on the other
      // device types; before the first one there is none (see `state`).
      Serial.println("failed to read from sensor!!!");
      if(++sensor_fails >= SENSOR_FAILSAFE_FAILS) {
        state.temperature = NAN;
        state.humidity = NAN;
      }
      // One diary line when the failsafe trips - the one the fridge writes
      // when its SHT fails - so the cloud can tell why the lamp went dark.
      if(sensor_fails == SENSOR_FAILSAFE_FAILS) {
        const TickType_t now = xTaskGetTickCount();
        if(sensor_fail_logged == 0 || now - sensor_fail_logged >= SENSOR_FAIL_LOG_INTERVAL) {
          cloud.log("message-ext-sensor-fail", 1);
          sensor_fail_logged = now;
        }
      }
      return;
    }

    sensor_fails = 0;
    state.temperature = temperature;
    state.humidity = humidity;
  }

  void LightController::checkDayCycle() {
    time_t now;
    struct tm * ptm;
    struct tm timeinfo;

    time(&now);
    ptm = gmtime ( &now );

    Serial.printf("[%02d:%02d:%02d] ", ptm->tm_hour, ptm->tm_min, ptm->tm_sec);

    state.timeofday = ptm->tm_sec + 60 * ptm->tm_min + 60 * 60 * ptm->tm_hour;

    if(settings.day > settings.night) {
      state.is_day = state.timeofday > settings.day || state.timeofday < settings.night;
    }
    else if(settings.day < settings.night) {
      state.is_day = state.timeofday > settings.day && state.timeofday < settings.night;
    }
    else {
      state.is_day = false;
    }
  }

  void LightController::fastloop() {
  }

  void LightController::loop() {

  grow::loop(cloud);
  updateSensors();
  checkDayCycle();

  if(settings.mqttcontrol) {
    Serial.println("Direct control mode active");;

    if(tickPassed(directmode_timer)) {
      Serial.println("DIRECTMODE TIMEOUT! REVERTING!");
      auto saved_settings = fg::settings().getStr("config");
      loadSettings(saved_settings.c_str());
    }
  }
  else if(sensor_fails >= SENSOR_FAILSAFE_FAILS) {
    // Nothing measures the air, so nothing guards the plants from the lamp's
    // heat: dark until a read succeeds, then the schedule takes over again.
    Serial.println("SENSOR ERROR!!! FAILSAVE MODE!!!");
    state.out_light = 0;
    out_light.set(0);
  }
  else {
    controlLight();
  }


  Serial.printf("%s T:%.2f°C H:%.0f%% L:%.0f\n\r",
    state.is_day ? "DAY" : "NIGHT", state.temperature, state.humidity, state.out_light);

  // Stack-allocated so this hot per-tick document never hits the heap
  // allocator. Capacity is sized for the keys populated below — bump it
  // (and the JSON_OBJECT_SIZE() terms) whenever a new field is added.
  StaticJsonDocument<
      JSON_OBJECT_SIZE(2)   // top: sensors, outputs
    + JSON_OBJECT_SIZE(2)   // sensors: temperature, humidity
    + JSON_OBJECT_SIZE(1)   // outputs: light
    + 32                    // small headroom
  > status;
  // A reading goes out only while there is one - from the first good read
  // until the failsafe trips - so a light without a working sensor leaves no
  // placeholder or stale figure in the history; the controller sends its
  // optional sensors the same way. `sensors` stays in the document, empty, so
  // its shape does not change.
  JsonObject sensors = status.createNestedObject("sensors");
  if(!isnan(state.temperature)) {
    sensors["temperature"] = state.temperature;
  }
  if(!isnan(state.humidity)) {
    sensors["humidity"] = state.humidity;
  }
  status["outputs"]["light"] = state.out_light;

  cloud.updateStatus(status);

  if (sntp_get_sync_status()) {
    printf("got time from sntp server\n");
    time_t now;
    struct tm timeinfo;
    time(&now);
    localtime_r(&now, &timeinfo);
    MCP7940.adjust(now);
  }
}

std::string LightController::serializeSettings() {
    DynamicJsonDocument doc(2048);

    doc["day"] = settings.day;
    doc["night"] = settings.night;
    doc["max_temperature"] = settings.max_temperature;
    doc["sunrise"] = settings.sunrise;
    doc["sunset"] = settings.sunset;
    doc["limit"] = settings.limit;

    std::stringstream stream;
    serializeJson(doc, stream);
    return stream.str();
}

// A setting saved unchanged writes nothing: an editor saves on a press,
// and a button that presses itself must not wear the flash out or upload
// the same document over and over.
void LightController::saveAndUploadSettings() {
    std::string config = serializeSettings();
    if(config == saved_config) {
      return;
    }
    saved_config = config;

    Serial.println(config.c_str());
    fg::settings().setStr("config", config.c_str());
    fg::settings().commit();
    cloud.updateConfig(config.c_str());
}

  void LightController::controlLight() {
    const uint32_t SECONDS_PER_DAY = 24 * 60 * 60;

    if(state.is_day) {

      static float light_current = 0.0f;

      // The overheat protection dims on the measured air only. Without a
      // reading the lamp follows its schedule: a made-up temperature would
      // either never dim it or, with `max_temperature` below the placeholder,
      // keep it dark, and a NAN here would stick in `light_current` for good.
      float out = 1.0f;
      if(!isnan(state.temperature)) {
        out = 1.0f - (state.temperature - settings.max_temperature) / LIGHT_TEMP_HYST;
      }

      // The ramps go round the clock: a window may run past midnight UTC, and
      // either ramp may cross it. Times past a day are a light that never goes
      // out, which has none.
      float max_out = 1.0f;
      if(settings.day < SECONDS_PER_DAY && settings.night <= SECONDS_PER_DAY) {
        const uint32_t since_on = (state.timeofday + SECONDS_PER_DAY - settings.day) % SECONDS_PER_DAY;
        const uint32_t until_off = (settings.night + SECONDS_PER_DAY - state.timeofday) % SECONDS_PER_DAY;
        if(since_on < settings.sunrise * 60) {
          max_out = since_on / (settings.sunrise * 60.0f);
        }
        if(until_off < settings.sunset * 60 && until_off / (settings.sunset * 60.0f) < max_out) {
          max_out = until_off / (settings.sunset * 60.0f);
        }
      }

      out = out > 1 ? 1 : out;
      out = out < 0 ? 0 : out;

      Serial.printf("OUT: %f\n\r", out);

      light_current = (1.0f - LIGHT_CONTROL_SPEED) * light_current + LIGHT_CONTROL_SPEED * out;

      //LOG("LIGHT: %f, %f, %f\n", out, light_current, max_out);

      if(light_current > max_out) {
        light_current = max_out;
      }

      light_current = light_current > 1.0f ? 1.0f : light_current;
      light_current = light_current < 0.0f ? 0.0f : light_current;

      light_current = light_current > (settings.limit / 100.0f) ? (settings.limit / 100.0f) : light_current;

      state.out_light = light_current * 100.0f;
      out_light.set(255.0f * light_current);
    }
    else {
      state.out_light = 0;
      out_light.set(state.out_light);
    }
  }

  void LightController::initStatusMenu(UserInterface* ui) {
    ui->push<Dashboard>(&state.temperature, &state.humidity, &state.out_light, &state.is_day, ui)
    ->onEnter([ui, this](){
      initSettingsMenu(ui);
    });
  }

  void LightController::initSettingsMenu(UserInterface* ui) {

    auto menu = ui->push<SelectMenu>(tr(Text::MENU));

    menu->addBack(ui);
    addGrowRow(menu, ui);

    menu->addOption(tr(Text::SYSTEM_TIME_UTC), ICON8_SUN, [ui, this](){
      ui->push<TimeEntry>(tr(Text::SYSTEM_TIME_UTC), state.timeofday, [ui, this, shown = state.timeofday / 60](uint32_t value) {
        // Unchanged, the clock keeps its seconds: presses alone would hold it at the minute.
        if(value / 60 == shown) {
          ui->pop();
          return;
        }
        struct timeval time_now;
        time_now.tv_sec = value;
        time_now.tv_usec = 0;
        settimeofday(&time_now, NULL);

        int hours = value / 3600;
        int minutes = (value - hours * 3600) / 60;
        DateTime now(2000, 1, 1, hours, minutes);
        MCP7940.adjust(now);
        ui->pop();
      });
    });

    menu->addOption(tr(Text::DAYRISE), ICON8_SUN, [ui, this](){
      ui->push<TimeEntry>(tr(Text::DAYRISE), settings.day, [ui, this](uint32_t value) {
        settings.day = value;
        saveAndUploadSettings();
        ui->pop();
      });
    });

    menu->addOption(tr(Text::NIGHTFALL), ICON8_MOON, [ui, this](){
      ui->push<TimeEntry>(tr(Text::NIGHTFALL), settings.night, [ui, this](uint32_t value) {
        settings.night = value;
        saveAndUploadSettings();
        ui->pop();
      });
    });

    menu->addOption(tr(Text::POWER_LIMIT), ICON8_SUN, [ui, this](){
      ui->push<FloatInput>(tr(Text::POWER_LIMIT), settings.limit, "%", 0, 100, 5, 0, [ui, this](float value) {
        settings.limit = value;
        saveAndUploadSettings();
        ui->pop();
      });
    });

    menu->addOption(tr(Text::OVERHEAT_PROTECTION), ICON8_THERMO, [ui, this](){
      ui->push<FloatInput>(tr(Text::OVERHEAT_PROTECTION), settings.max_temperature, "C", 0, 40, 1, 0, [ui, this](float value) {
        settings.max_temperature = value;
        saveAndUploadSettings();
        ui->pop();
      });
    });

    menu->addOption(tr(Text::SUNRISE), ICON8_SUN, [ui, this](){
      ui->push<FloatInput>(tr(Text::SUNRISE), settings.sunrise, "min", 0, 60, 1, 0, [ui, this](float value) {
        settings.sunrise = value;
        saveAndUploadSettings();
        ui->pop();
      });
    });

    menu->addOption(tr(Text::SUNSET), ICON8_MOON, [ui, this](){
      ui->push<FloatInput>(tr(Text::SUNSET), settings.sunset, "min", 0, 60, 1, 0, [ui, this](float value) {
        settings.sunset = value;
        saveAndUploadSettings();
        ui->pop();
      });
    });

    menu->addOption("Terp Cam", ICON8_GEAR, [ui, this](){
      showTerpCamUi(ui, &cloud);
    });

    menu->addOption(tr(Text::WIFI_CONNECTION), ICON8_WIFI, [ui, this](){
      showWifiUi(ui, &cloud);
    });

    menu->addOption(tr(Text::SETTINGS), ICON8_GEAR, [ui, this](){
      showSettingsUi(ui, [ui, this](){ initSettingsMenu(ui); });
    });
  }

  void LightController::init() {
    Wire.begin(PIN_SDA, PIN_SCL);
    Wire1.begin(PIN_SENSOR_I2CSDA, PIN_SENSOR_I2CSCL, SENSOR_I2C_FRQ);
    delay(100);

    while (!MCP7940.begin()) {  // Initialize RTC communications
      Serial.println(F("Unable to find MCP7940N. Checking again in 3s."));  // Show error and wait
      delay(3000);
    }  // of loop until device is located
    Serial.println(F("MCP7940N initialized."));
    if (MCP7940.getPowerFail()) {  // Check for a power failure
      Serial.println(F("Power failure mode detected!\n"));
      Serial.print(F("Power failed at   "));
      DateTime now = MCP7940.getPowerDown();                      // Read when the power failed
      sprintf(inputBuffer, "....-%02d-%02d %02d:%02d:..",         // Use sprintf() to pretty print
              now.month(), now.day(), now.hour(), now.minute());  // date/time with leading zeros
      Serial.println(inputBuffer);
      Serial.print(F("Power restored at "));
      now = MCP7940.getPowerUp();                                 // Read when the power restored
      sprintf(inputBuffer, "....-%02d-%02d %02d:%02d:..",         // Use sprintf() to pretty print
              now.month(), now.day(), now.hour(), now.minute());  // date/time with leading zeros
      Serial.println(inputBuffer);
      MCP7940.clearPowerFail();  // Reset the power fail switch

    } else {
      while (!MCP7940.deviceStatus()) {  // Turn oscillator on if necessary
        Serial.println(F("Oscillator is off, turning it on."));
        bool deviceStatus = MCP7940.deviceStart();  // Start oscillator and return state
        if (!deviceStatus) {                        // If it didn't start
          Serial.println(F("Oscillator did not start, trying again."));  // Show error and
          delay(1000);                                                   // wait for a second
        }                // of if-then oscillator didn't start
      }                  // of while the oscillator is off
      if (!MCP7940.getBattery()) {  // Check if successful
        MCP7940.setBattery(true);     // enable battery backup mode
      }                        // if-then battery mode couldn't be set
    }                          // of if-then-else we have detected a priorpower failure

    DateTime now = MCP7940.now();
    sprintf(inputBuffer, "....-%02d-%02d %02d:%02d:..",         // Use sprintf() to pretty print
    now.month(), now.day(), now.hour(), now.minute());  // date/time with leading zeros
    Serial.println(inputBuffer);
    timeval epoch = {(time_t)now.unixtime(), 0};
    settimeofday((const timeval*)&epoch, 0);

    sntp_setoperatingmode(SNTP_OPMODE_POLL);
    sntp_setservername(0, "pool.ntp.org");
    sntp_init();

    if (sht.init(Wire1)) {
        Serial.print("init(): success\n");
    } else {
        Serial.print("init(): failed\n");
    }
    sht.setAccuracy(SHTSensor::SHT_ACCURACY_MEDIUM); // only supported by SHT3x

    auto saved_settings = fg::settings().getStr("config");
    loadSettings(saved_settings.c_str());
    saved_config = serializeSettings();

    cloud.reportConfigWith([this]() { return serializeSettings(); });

    cloud.onConfig([&](const String & payload) {

      Serial.println("received settings from cloud");

      loadSettings(payload);

      if(settings.mqttcontrol) {
        directmode_timer = xTaskGetTickCount() + DIRECTMODE_TIMEOUT;
      }
      else {
        fg::settings().setStr("config", payload.c_str());
        fg::settings().commit();
        saved_config = serializeSettings();
      }

      loop();

    });

    cloud.onControl([&](std::pair<std::string, std::string> output) {
      if(settings.mqttcontrol) {
        if(output.first == std::string("light")) {
          state.out_light = atof(output.second.c_str());
          out_light.set(2.55f * state.out_light);
        }
      }
    });

    cloud.onCommand([&](const JsonDocument& command) {
      // if(command["action"] && command["action"] == std::string("test")) {
      //   testmode_duration = TESTMODE_MAX_DURATION;
      // }
      // else if(command["action"] && command["action"] == std::string("stoptest")) {
      //   testmode_duration = 0;
      // }
      // The grow standing in the place, for the grow screens.
      if(!grow::handleCommand(command)) {
        wifiHandleTerpCamCommand(command);
      }
    });

    wifiAddCapability(grow::CAP);
    wifiInitTerpCamCloudReporting(&cloud);
  }

  template<class T> inline void loadIfAvaliable(T& val, DynamicJsonDocument doc) {
    if(!doc.isNull()) {
      val = doc.as<T>();
    }
    else {
      Serial.println("error loading settings field");
    }
  }

  template<> inline void loadIfAvaliable(String& val, DynamicJsonDocument doc) {
    if(!doc.isNull()) {
      val = doc.as<const char*>();
    }
    else {
      Serial.println("error loading settings field");
    }
  }

  void LightController::loadSettings(const String& settings_json) {
    LightControllerSettings new_settings;
    DynamicJsonDocument doc(2048);
    DeserializationError error = deserializeJson(doc, settings_json);

    // Test if parsing succeeds.
    if (error) {
      Serial.println("error parsing settings json");
      settings = new_settings;
    }
    else {
      Serial.println(settings_json);

      loadIfAvaliable(new_settings.mqttcontrol, doc["mqttcontrol"]);
      loadIfAvaliable(new_settings.day, doc["day"]);
      loadIfAvaliable(new_settings.night, doc["night"]);
      loadIfAvaliable(new_settings.max_temperature, doc["max_temperature"]);
      loadIfAvaliable(new_settings.limit, doc["limit"]);
      loadIfAvaliable(new_settings.sunrise, doc["sunrise"]);
      loadIfAvaliable(new_settings.sunset, doc["sunset"]);

    }

    Serial.printf("#################################################\n\r");
    Serial.printf("new_settings.day:             %d\n\r", new_settings.day);
    Serial.printf("new_settings.night:           %d\n\r", new_settings.night);
    Serial.printf("new_settings.max_temperature: %.2f\n\r", new_settings.max_temperature);
    Serial.printf("new_settings.limit:           %.0f\n\r", new_settings.limit);
    Serial.printf("new_settings.sunrise:         %.0f\n\r", new_settings.sunrise);
    Serial.printf("new_settings.sunset:          %.0f\n\r", new_settings.sunset);
    Serial.printf("#################################################\n\r");

    settings = new_settings;
  }

}