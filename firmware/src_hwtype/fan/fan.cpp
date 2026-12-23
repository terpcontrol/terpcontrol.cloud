#include "fan.h"
#include "dashboard.h"
#include "grow.h"
#include "growui.h"
#include "wifi.h"
#include "language.h"
#include "time.h"
#include "esp_sntp.h"

#include <sstream>
namespace fg {


  template<class T> inline void loadIfAvaliable(T& val, DynamicJsonDocument doc) {
    if(!doc.isNull()) {
      val = doc.as<T>();
    }
    else {
      Serial.println("error loading settings field");
    }
  }

  static uint32_t rpm = 0;

  static void IRAM_ATTR rpm_counter() {
    rpm++;
  }

  std::unique_ptr<AutomationController> createController(Fridgecloud& cloud) {
    return std::unique_ptr<AutomationController>(new FanController(cloud));
  }

  FanController::FanController(Fridgecloud& cloud) :cloud(cloud), out_fan(PIN_FAN, 0) {}

  void FanController::updateSensors() {

    float temperature, humidity;

    uint8_t tries = 0;
    for(; tries < 10; tries++) {
      if (sht.readSample()) {
        temperature = sht.getTemperature();
        humidity = sht.getHumidity();
        humidity = humidity > 100.0 ? 100.0 : humidity;
        break;
      }
    }
    if(tries >= 10) {
      // The last good reading stands, as on the other device types; before
      // the first one there is none (see `state`).
      Serial.println("failed to read from sensor!!!");
      return;
    }

    state.temperature = temperature;
    state.humidity = humidity;
  }

  void FanController::checkDayCycle() {
    auto optical = analogRead(PIN_LIGHTSENSOR);
    state.is_day = optical > THRESHHOLD_DAYLIGHT;
    state.optical = optical;

    time_t now;
    struct tm * ptm;
    struct tm timeinfo;

    time(&now);
    ptm = gmtime ( &now );

    Serial.printf("[%02d:%02d:%02d] ", ptm->tm_hour, ptm->tm_min, ptm->tm_sec);

    state.timeofday = ptm->tm_sec + 60 * ptm->tm_min + 60 * 60 * ptm->tm_hour;
  }

  void FanController::controlFan() {
  float t_min, t_max, h_min, h_max, max;
  static float fan_current = 0.0f;

  // A regulating mode steers by the measured air only. Until the sensor has
  // given a reading the fan runs at the fixed speed of the half, as in the
  // fixed mode: a made-up figure would steer it by air nobody measured, and a
  // NAN here would stick in `fan_current` for good.
  const bool has_reading = !isnan(state.temperature) && !isnan(state.humidity);

  if(settings.mode != FanControllerSettings::MODE_FIXED && has_reading) {
    if(state.is_day) {
      t_min = settings.day.temperature - HALF_HYST_TEMPERATURE;
      t_max = settings.day.temperature + HALF_HYST_TEMPERATURE;
      h_min = settings.day.humidity - HALF_HYST_HUMIDITY;
      h_max = settings.day.humidity + HALF_HYST_HUMIDITY;
      max   = settings.day.max_speed;
    }
    else {
      t_min = settings.night.temperature - HALF_HYST_TEMPERATURE;
      t_max = settings.night.temperature + HALF_HYST_TEMPERATURE;
      h_min = settings.night.humidity - HALF_HYST_HUMIDITY;
      h_max = settings.night.humidity + HALF_HYST_HUMIDITY;
      max   = settings.night.max_speed;
    }

    float t_out = (state.temperature - t_min) / (t_max - t_min);
    float h_out = (state.humidity - h_min) / (h_max - h_min);

    float out = 0;

    if(settings.mode == FanControllerSettings::MODE_BOTH) {
      out = t_out > h_out ? t_out : h_out;
    }
    else if(settings.mode == FanControllerSettings::MODE_TEMPERATURE) {
      out = t_out;
    }
    else {
      out = h_out;
    }

    out = out > 1 ? 1 : out;
    out = out < 0 ? 0 : out;

    float fan_out = settings.min_speed + out * (max - settings.min_speed);

    fan_current = (1.0f - controlspeed) * fan_current + controlspeed * fan_out;

    if(fan_current < settings.min_speed) {
      fan_current = settings.min_speed;
    }
    if(fan_current > max) {
      fan_current = max;
    }
  }
  else {
    if(state.is_day) {
      fan_current = settings.day.fixed_speed;
    }
    else {
      fan_current = settings.night.fixed_speed;
    }
  }

  if(settings.co2inject.enabled) {
    bool co2inject_active = true;
    if(settings.co2inject.usedaynight) {
      if(settings.co2inject.day > settings.co2inject.night) {
        co2inject_active = state.timeofday > settings.co2inject.day || state.timeofday < settings.co2inject.night;
      }
      else if(settings.co2inject.day < settings.co2inject.night) {
        co2inject_active = state.timeofday > settings.co2inject.day && state.timeofday < settings.co2inject.night;
      }
      else {
        co2inject_active = false;
      }
    }
    if(co2inject_active) {
      if(state.timeofday % (settings.co2inject.period * 60) < settings.co2inject.duration * 60) {
        if(fan_current > settings.co2inject.speed) {
          fan_current = settings.co2inject.speed;
        }
      }
    }
  }

  uint8_t pid_send = 255 - (uint8_t)(255.0f * fan_current / 100.0f);
  state.fanspeed = fan_current;
  out_fan.set(pid_send);
}

void FanController::fastloop() {
}

void FanController::loop() {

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
  else {
    controlFan();
  }

  state.rpm = (float)rpm * 60.0f / 2.0f;
  rpm = 0;

  // Stack-allocated so this hot per-tick document never hits the heap
  // allocator. Capacity is sized for the keys populated below — bump it
  // (and the JSON_OBJECT_SIZE() terms) whenever a new field is added.
  StaticJsonDocument<
      JSON_OBJECT_SIZE(2)   // top: sensors, outputs
    + JSON_OBJECT_SIZE(4)   // sensors: temperature, humidity, rpm, day
    + JSON_OBJECT_SIZE(1)   // outputs: fan
    + 32                    // small headroom
  > status;
  // A reading goes out only once the sensor has given one, so a fan without a
  // working sensor leaves no placeholder in the history.
  JsonObject sensors = status.createNestedObject("sensors");
  if(!isnan(state.temperature)) {
    sensors["temperature"] = state.temperature;
  }
  if(!isnan(state.humidity)) {
    sensors["humidity"] = state.humidity;
  }
  sensors["rpm"] = state.rpm;
  sensors["day"] = state.is_day ? 1.0 : 0.0;
  status["outputs"]["fan"] = state.fanspeed;

  cloud.updateStatus(status);

  Serial.printf("%s T:%.2f°C H:%.0f%% F:%.0f\n\r",
    state.is_day ? "DAY" : "NIGHT", state.temperature, state.humidity, state.fanspeed);

  if (sntp_get_sync_status()) {
    printf("got time from sntp server\n");
    time_t now;
    struct tm timeinfo;
    time(&now);
  }
}

// A setting saved unchanged writes nothing: an editor saves on a press,
// and a button that presses itself must not wear the flash out or upload
// the same document over and over.
void FanController::saveAnduploadSettings() {
  {
    const std::string config = serializeSettings();
    if(config == saved_config) {
      return;
    }
    saved_config = config;
  }
  // The menu's fields go into the stored document, which keeps what only the
  // cloud sets (day and night, the period). The keys written here before were
  // read by nothing: an edit made while the fan was offline was lost on the
  // next boot (online, the cloud's echo of the upload stored it).
  {
    DynamicJsonDocument stored(2048);
    if(deserializeJson(stored, fg::settings().getStr("config")) || !stored.is<JsonObject>()) {
      stored.to<JsonObject>();
    }
    stored["day"]["temperature"] = settings.day.temperature;
    stored["day"]["humidity"] = settings.day.humidity;
    stored["day"]["fixed_speed"] = settings.day.fixed_speed;
    stored["day"]["max_speed"] = settings.day.max_speed;
    stored["night"]["temperature"] = settings.night.temperature;
    stored["night"]["humidity"] = settings.night.humidity;
    stored["night"]["fixed_speed"] = settings.night.fixed_speed;
    stored["night"]["max_speed"] = settings.night.max_speed;
    stored["mode"] = settings.mode;
    stored["min_speed"] = settings.min_speed;
    std::stringstream merged;
    serializeJson(stored, merged);
    fg::settings().setStr("config", merged.str().c_str());
    fg::settings().commit();
  }

  std::string config = serializeSettings();
  Serial.println(config.c_str());
  cloud.updateConfig(config.c_str());
}

std::string FanController::serializeSettings() {
  StaticJsonDocument<512> config;
  config["day"]["temperature"] = settings.day.temperature;
  config["day"]["humidity"] = settings.day.humidity;

  config["day"]["fixed_speed"] = settings.day.fixed_speed;
  config["day"]["max_speed"] = settings.day.max_speed;
  config["night"]["temperature"] = settings.night.temperature;
  config["night"]["humidity"] = settings.night.humidity;
  config["night"]["fixed_speed"] = settings.night.fixed_speed;
  config["night"]["max_speed"] = settings.night.max_speed;
  config["mode"] = settings.mode;
  config["min_speed"] = settings.min_speed;

  std::stringstream stream;
  serializeJson(config, stream);
  return stream.str();
}

  void FanController::initStatusMenu(UserInterface* ui) {
    ui->push<Dashboard>(&state.temperature, &state.humidity, &state.fanspeed, &state.rpm, &state.is_day, ui)
    ->onEnter([ui, this](){
      initSettingsMenu(ui);
    });
  }

  void FanController::initSettingsMenu(UserInterface* ui) {
    auto menu = ui->push<SelectMenu>(tr(Text::MENU));

    menu->addBack(ui);
    addGrowRow(menu, ui);

    menu->addOption(tr(Text::CONTROL_MODE), ICON8_GEAR, [ui, this](){
      // A mode the list does not show opens on the first: pressed through it
      // would be set to that one.
      const bool shown = settings.mode < 4;
      // Its own pointer for the callback: only a press without a turn keeps the mode.
      auto picker = std::make_shared<SelectInput*>(nullptr);
      *picker = ui->push<SelectInput>(tr(Text::CONTROL_MODE), shown ? settings.mode : 0, std::vector<std::string>{tr(Text::FIXED), tr(Text::FAN_MODE_T), tr(Text::FAN_MODE_RH), tr(Text::FAN_MODE_T_RH)}, [ui, this, shown, picker](uint32_t mode) {
        if(!shown && !(*picker)->changed) {
          ui->pop();
          return;
        }
        settings.mode = mode;
        Serial.print("MODE:");
        Serial.println(mode);
        ui->pop();
        ui->pop();
        initSettingsMenu(ui);
        saveAnduploadSettings();
      });
      // The mode in force is not among the choices: none is ticked.
      if(!shown) (*picker)->markCurrent(false);
    });

    if(settings.mode == 0) {
      menu->addOption(tr(Text::DAY_SPEED), ICON8_SUN, [ui, this](){
        ui->push<FloatInput>(tr(Text::DAY_SPEED), settings.day.fixed_speed, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.day.fixed_speed = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
      menu->addOption(tr(Text::NIGHT_SPEED), ICON8_MOON, [ui, this](){
        ui->push<FloatInput>(tr(Text::NIGHT_SPEED), settings.night.fixed_speed, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.night.fixed_speed = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
    }
    if(settings.mode == 1 || settings.mode == 3) {
      menu->addOption(tr(Text::DAY_TEMPERATURE), ICON8_THERMO, [ui, this](){
        ui->push<FloatInput>(tr(Text::DAY_TEMPERATURE), settings.day.temperature, "C", 0, 50, 1, 0, [ui, this](float value) {
          settings.day.temperature = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
      menu->addOption(tr(Text::NIGHT_TEMPERATURE), ICON8_THERMO, [ui, this](){
        ui->push<FloatInput>(tr(Text::NIGHT_TEMPERATURE), settings.night.temperature, "C", 0, 50, 1, 0, [ui, this](float value) {
          settings.night.temperature = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
    }
    if(settings.mode == 2 || settings.mode == 3) {
      menu->addOption(tr(Text::DAY_HUMIDITY), ICON8_DROP, [ui, this](){
        ui->push<FloatInput>(tr(Text::DAY_HUMIDITY), settings.day.humidity, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.day.humidity = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
      menu->addOption(tr(Text::NIGHT_HUMIDITY), ICON8_DROP, [ui, this](){
        ui->push<FloatInput>(tr(Text::NIGHT_HUMIDITY), settings.night.humidity, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.night.humidity = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
    }
    if(settings.mode != 0) {
      menu->addOption(tr(Text::MIN_SPEED), ICON8_FAN, [ui, this](){
        ui->push<FloatInput>(tr(Text::MIN_SPEED), settings.min_speed, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.min_speed = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
      menu->addOption(tr(Text::MAX_SPEED_DAY), ICON8_SUN, [ui, this](){
        ui->push<FloatInput>(tr(Text::MAX_SPEED_DAY), settings.day.max_speed, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.day.max_speed = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
      menu->addOption(tr(Text::MAX_SPEED_NIGHT), ICON8_MOON, [ui, this](){
        ui->push<FloatInput>(tr(Text::MAX_SPEED_NIGHT), settings.night.max_speed, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.night.max_speed = value;
          saveAnduploadSettings();
          ui->pop();
        });
      });
    }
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

  void FanController::init() {
    Wire.begin(PIN_SDA, PIN_SCL);
    Wire1.begin(PIN_SENSOR_I2CSDA, PIN_SENSOR_I2CSCL, SENSOR_I2C_FRQ);
    delay(100);

    sntp_setoperatingmode(SNTP_OPMODE_POLL);
    sntp_setservername(0, "pool.ntp.org");
    sntp_init();

    if (sht.init(Wire1)) {
        Serial.print("init(): success\n");
    } else {
        Serial.print("init(): failed\n");
    }
    sht.setAccuracy(SHTSensor::SHT_ACCURACY_MEDIUM); // only supported by SHT3x

    pinMode(PIN_LIGHTSENSOR, INPUT_PULLUP);
    pinMode(PIN_RPM, INPUT_PULLUP);
    attachInterrupt(PIN_RPM, rpm_counter, FALLING);

    auto saved_settings = fg::settings().getStr("config");
    loadSettings(saved_settings.c_str());
    saved_config = serializeSettings();

    // Values older firmware wrote under keys of their own, read by nothing.
    if(fg::settings().has("d_t")) {
      for(const char* key : {"d_t", "d_h", "d_fs", "d_ms", "n_t", "n_h", "n_fs", "n_ms", "m", "ms"}) {
        fg::settings().erase(key);
      }
      fg::settings().commit();
    }

    cloud.reportConfigWith([this]() { return serializeSettings(); });

    cloud.onConfig([&](const String& payload) {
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

    cloud.onCommand([&](const JsonDocument& command) {
      if(command["action"] && command["action"] == std::string("test")) {
        testmode_duration = TESTMODE_MAX_DURATION;
      }
      else if(command["action"] && command["action"] == std::string("stoptest")) {
        testmode_duration = 0;
      }
      else if(grow::handleCommand(command)) {
        // The grow standing in the place, for the grow screens.
      }
      else {
        wifiHandleTerpCamCommand(command);
      }
    });

    wifiAddCapability(grow::CAP);
    wifiInitTerpCamCloudReporting(&cloud);


    cloud.onControl([&](std::pair<std::string, std::string> output) {
      if(settings.mqttcontrol) {
        if(output.first == std::string("fan")) {
          state.fanspeed = atof(output.second.c_str());
          out_fan.set(255 - 2.55f * state.fanspeed);
        }
      }
    });
  }

  void FanController::loadSettings(const String& settings_json) {
    FanControllerSettings new_settings;
    DynamicJsonDocument doc(2048);
    DeserializationError error = deserializeJson(doc, settings_json);

    // Test if parsing succeeds.
    if (error) {
      Serial.println("error parsing settings json");
      settings = new_settings;
    }
    else {
      loadIfAvaliable(new_settings.mqttcontrol, doc["mqttcontrol"]);
      loadIfAvaliable(new_settings.mode, doc["mode"]);
      loadIfAvaliable(new_settings.min_speed, doc["min_speed"]);
      loadIfAvaliable(new_settings.day.temperature, doc["day"]["temperature"]);
      loadIfAvaliable(new_settings.day.humidity, doc["day"]["humidity"]);
      loadIfAvaliable(new_settings.day.fixed_speed, doc["day"]["fixed_speed"]);
      loadIfAvaliable(new_settings.day.max_speed, doc["day"]["max_speed"]);
      loadIfAvaliable(new_settings.night.temperature, doc["night"]["temperature"]);
      loadIfAvaliable(new_settings.night.humidity, doc["night"]["humidity"]);
      loadIfAvaliable(new_settings.night.fixed_speed, doc["night"]["fixed_speed"]);
      loadIfAvaliable(new_settings.night.max_speed, doc["night"]["max_speed"]);
      if(!doc["co2inject"]["device_id"].isNull()) {
        new_settings.co2inject.enabled = true;
        loadIfAvaliable(new_settings.co2inject.speed, doc["co2inject"]["speed"]);
        loadIfAvaliable(new_settings.co2inject.usedaynight, doc["co2inject"]["usedaynight"]);
        loadIfAvaliable(new_settings.co2inject.day, doc["co2inject"]["day"]);
        loadIfAvaliable(new_settings.co2inject.night, doc["co2inject"]["night"]);
        loadIfAvaliable(new_settings.co2inject.period, doc["co2inject"]["period"]);
        // The slowing divides by the period; none at all is read as one left out.
        if(new_settings.co2inject.period == 0) {
          new_settings.co2inject.period = FanControllerSettings().co2inject.period;
        }
        loadIfAvaliable(new_settings.co2inject.duration, doc["co2inject"]["duration"]);
      }
    }

    Serial.printf("#################################################\n\r");
    Serial.printf("new_settings.mode:                %d\n\r", new_settings.mode);
    Serial.printf("new_settings.min_speed:           %.0f\n\r", new_settings.min_speed);
    Serial.printf("new_settings.day.temperature:     %.2f\n\r", new_settings.day.temperature);
    Serial.printf("new_settings.day.humidity:        %.0f\n\r", new_settings.day.humidity);
    Serial.printf("new_settings.day.fixed_speed:     %.0f\n\r", new_settings.day.fixed_speed);
    Serial.printf("new_settings.day.max_speed:       %.0f\n\r", new_settings.day.max_speed);
    Serial.printf("new_settings.night.temperature:   %.2f\n\r", new_settings.night.temperature);
    Serial.printf("new_settings.night.humidity:      %.0f\n\r", new_settings.night.humidity);
    Serial.printf("new_settings.night.fixed_speed:   %.0f\n\r", new_settings.night.fixed_speed);
    Serial.printf("new_settings.night.max_speed:     %.0f\n\r", new_settings.night.max_speed);
    if(new_settings.co2inject.enabled) {
      Serial.printf("new_settings.co2inject.speed:     %.0f\n\r", new_settings.co2inject.speed);
      Serial.printf("new_settings.co2inject.usedaynight:     %u\n\r", new_settings.co2inject.usedaynight);
      Serial.printf("new_settings.co2inject.day:     %lu\n\r", new_settings.co2inject.day);
      Serial.printf("new_settings.co2inject.night:     %lu\n\r", new_settings.co2inject.night);
      Serial.printf("new_settings.co2inject.period:     %lu\n\r", new_settings.co2inject.period);
      Serial.printf("new_settings.co2inject.duration:     %lu\n\r", new_settings.co2inject.duration);
    }
    Serial.printf("#################################################\n\r");

    settings = new_settings;
  }

}