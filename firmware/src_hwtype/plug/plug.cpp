#include "plug.h"
#include "dashboard.h"
#include "devicetime.h"
#include "grow.h"
#include "growui.h"
#include "wifi.h"
#include "language.h"
#include <MCP7940.h>
#include <sstream>

#include "time.h"
#include "esp_sntp.h"

#define SCD4X_I2C_ADDRESS 0x62

const uint8_t  SPRINTF_BUFFER_SIZE{32};
MCP7940_Class MCP7940;
char          inputBuffer[32];

static double ntcToTemp(uint16_t adc_val) {
  double R1 = 100000.0;   // voltage divider resistor value
  double Beta = 4250.0;  // Beta value
  double To = 298.15;    // Temperature in Kelvin for 25 degree Celsius
  double Ro = 100000.0;   // Resistance of Thermistor at 25 degree Celsius

  double adc_max = 4095.0;

  auto Rt = R1 * (double)adc_val / (adc_max - (double)adc_val);

  auto T = 1/(1/To + log(Rt/Ro)/Beta);    // Temperature in Kelvin
  auto Tc = T - 273.15;                   // Celsius
  return Tc;
}


namespace fg {

  std::unique_ptr<AutomationController> createController(Fridgecloud& cloud) {
    return std::unique_ptr<AutomationController>(new PlugController(cloud));
  }


  void PlugController::updateSensors() {

    float temperature, humidity;
    uint16_t co2 = 0;
    char errorString[200];
    uint8_t error;

    static unsigned sensor_fails = 0;
    bool has_reading = false;

    Wire.end();
    Wire.begin(PIN_SENSOR_I2CSDA, PIN_SENSOR_I2CSCL, SENSOR_I2C_FRQ);

    if(state.sensor_type == SENSOR_TYPE_SLAVE) {
      Serial.println("SENSOR IS SLAVE");
      if(daisyslave.read()) {
        state.co2 = daisyslave.getCo2();
        state.temperature = daisyslave.getTemperature();
        state.humidity = daisyslave.getHumidity();
        Serial.printf("TEMP: %f, HUM: %f, CO2: %f\n", daisyslave.getTemperature(), daisyslave.getHumidity(), daisyslave.getCo2());
        has_reading = true;
      }
      else {
        sensor_fails++;
      }
    }
    else if(state.sensor_type == SENSOR_TYPE_SHT) {
      Serial.println("SENSOR IS SHT");
      uint8_t tries = 0;
      for(; tries < 2; tries++) {
        if (sht21.readSample()) {
          temperature = sht21.getTemperature();
          humidity = sht21.getHumidity();
          break;
        }
      }
      if(tries >= 2) {
        Serial.println("failed to read from temperature/humidity sensor!!!");
        sensor_fails++;
      }
      else {
        state.temperature = temperature;
        state.humidity = humidity;
        has_reading = true;
      }
      state.co2 = 0;
    }
    else if(state.sensor_type == SENSOR_TYPE_SCD) {
      Serial.println("SENSOR IS SCD");

      for(uint8_t tries = 0; tries < 2; tries++) {
        uint16_t isDataReady = 0;
        error = scd4x.getDataReadyStatus(isDataReady);
        if (error) {
            Serial.println("Error trying to execute getDataReadyFlag(): ");
            sensor_fails++;
            continue;
        }
        if(isDataReady == 32774) {
          float temperature, humidity;
          uint16_t co2 = 0;
          error = scd4x.readMeasurement(co2, temperature, humidity);
          if (error) {
              Serial.println("Error trying to execute readMeasurement(): ");
              sensor_fails++;
              continue;
          } else if (co2 == 0) {
              Serial.println("Invalid sample detected, skipping.");
              sensor_fails++;
              continue;
          } else {
              state.co2 = co2;
              state.temperature = temperature;
              state.humidity = humidity;
              has_reading = true;
            break;
          }
        }
      }

      // An SCD4x that lost its supply for a moment answers as before but has
      // stopped measuring, so nothing above counts as a failure. It is started
      // again like one that went missing.
      if(has_reading) {
        last_scd_sample = xTaskGetTickCount();
      }
      else if(xTaskGetTickCount() - last_scd_sample > SCD_SAMPLE_TIMEOUT) {
        Serial.println("no sample from the CO2 sensor!!!");
        sensor_fails = MAX_SENSOR_FAILS;
      }
    }
    else {
      Serial.println("NO SENSOR!");
      Wire.end();
      if(initSensor()) {
        sensor_fails = 0;
      }
    }

    // The sensors read above 100 % in saturated air (the SHT21 up to 119 %);
    // report what the fridge and the controller report.
    state.humidity = state.humidity > 100.0 ? 100.0 : state.humidity;

    Wire.end();
    Wire.begin(PIN_SDA, PIN_SCL);

    // Only a reading makes the air known: a sensor that was merely found, at
    // boot or after a failure, has not measured it yet, and `state` holds 0 or
    // a value from before.
    if(has_reading) {
      sensor_fails = 0;
      sensors_valid = true;
    }
    else if(sensor_fails >= MAX_SENSOR_FAILS) {
      sensors_valid = false;
      state.sensor_type = SENSOR_TYPE_NONE;
    }
  }

  void PlugController::checkDayCycle() {
    time_t now;
    struct tm * ptm;
    struct tm timeinfo;

    time(&now);
    ptm = gmtime ( &now );

    Serial.printf("[%02d:%02d:%02d] ", ptm->tm_hour, ptm->tm_min, ptm->tm_sec);

    state.timeofday = ptm->tm_sec + 60 * ptm->tm_min + 60 * 60 * ptm->tm_hour;

    if(settings.daynight.day > settings.daynight.night) {
      state.is_day = state.timeofday > settings.daynight.day || state.timeofday < settings.daynight.night;
    }
    else if(settings.daynight.day < settings.daynight.night) {
      state.is_day = state.timeofday > settings.daynight.day && state.timeofday < settings.daynight.night;
    }
    else {
      state.is_day = false;
    }
  }


  void PlugController::controlDehumidifier() {
    static uint8_t output = 0;
    if(settings.usedaynight && !state.is_day) {
      if(state.humidity > settings.dehumidify.night.on) {
        output = 1;
      }
      else if(state.humidity < settings.dehumidify.night.off) {
        output = 0;
      }
    }
    else {
      if(state.humidity > settings.dehumidify.day.on) {
        output = 1;
      }
      else if(state.humidity < settings.dehumidify.day.off) {
        output = 0;
      }
    }

    Serial.println(output);

    checkLimits(output);
  }

  void PlugController::controlHumidifier() {
    static uint8_t output = 0;
    if(settings.usedaynight && !state.is_day) {
      if(state.humidity < settings.humidify.night.on) {
        output = 1;
      }
      else if(state.humidity > settings.humidify.night.off) {
        output = 0;
      }
    }
    else {
      if(state.humidity < settings.humidify.day.on) {
        output = 1;
      }
      else if(state.humidity > settings.humidify.day.off) {
        output = 0;
      }
    }

    Serial.println(output);

    checkLimits(output);
  }


  void PlugController::controlCooler() {
    static uint8_t cooling = 0;
    if(settings.usedaynight && !state.is_day) {
      if(state.temperature > settings.cooler.night.on) {
        cooling = 1;
      }
      else if(state.temperature < settings.cooler.night.off) {
        cooling = 0;
      }
    }
    else {
      if(state.temperature > settings.cooler.day.on) {
        cooling = 1;
      }
      else if(state.temperature < settings.cooler.day.off) {
        cooling = 0;
      }
    }

    checkLimits(cooling);
  }

  void PlugController::controlHeater() {
    static uint8_t heating = 0;
    if(settings.usedaynight && !state.is_day) {
      if(state.temperature < settings.heater.night.on) {
        heating = 1;
      }
      else if(state.temperature > settings.heater.night.off) {
        heating = 0;
      }
    }
    else {
      if(state.temperature < settings.heater.day.on) {
        heating = 1;
      }
      else if(state.temperature > settings.heater.day.off) {
        heating = 0;
      }
    }

    Serial.println(heating);

    checkLimits(heating);
  }

  void PlugController::controlCo2() {
    Serial.print("TIME:");
    Serial.println(state.timeofday % (settings.co2.period * 60));
    static uint8_t co2 = 0;
    if(state.co2 > 0) {
      if(!settings.usedaynight || state.is_day) {
        if(state.timeofday % (settings.co2.period * 60) < settings.co2.duration * 60 || settings.co2.mode == PlugControllerSettings::CO2MODE_CONST) {
          if(state.co2 < settings.co2.on) {
            co2 = 1;
          }
          if(state.co2 > settings.co2.off) {
            co2 = 0;
          }
        }
        else {
          co2 = 0;
        }
      }
      else {
        co2 = 0;
      }
      checkLimits(co2);
    }
    else {
      switchRelay(0);
    }

  }

  void PlugController::controlTimer() {
    bool inside_timer = false;
    for(auto timeframe : settings.timer.timeframes) {
      uint32_t end = timeframe.ontime + timeframe.duration * 60;
      Serial.printf("ON: %d DUR: %d TIME: %d\n\r", timeframe.ontime, timeframe.duration * 60, state.timeofday);
      Serial.printf("ON: %d END: %d TIME: %d\n\r", timeframe.ontime, end, state.timeofday);

      if(end > 24 * 3600) {
        // Window crosses UTC midnight: ON from ontime until 24:00 (pre-midnight
        // part) and from 00:00 until end-24h (post-midnight part).
        if(state.timeofday >= timeframe.ontime || state.timeofday < end - 24 * 3600) {
          inside_timer = true;
        }
      }
      else {
        if(state.timeofday >= timeframe.ontime && state.timeofday < end) {
          inside_timer = true;
        }
      }
    }
    Serial.printf("TIMER: %s\n\r", inside_timer ? "ON" : "OFF");
    switchRelay(inside_timer);
  }

  void PlugController::checkLimits(uint8_t output) {
    static bool overtemperature_limited = false;
    if(settings.limits.overtemperature.enabled) {
      if(state.temperature > settings.limits.overtemperature.limit) {
        overtemperature_limited = true;
      }
      else if(state.temperature < settings.limits.overtemperature.limit - settings.limits.overtemperature.hysteresis) {
        overtemperature_limited = false;
      }
    }
    else {
      overtemperature_limited = false;
    }

    static bool undertemperature_limited = false;
    if(settings.limits.undertemperature.enabled) {
      if(state.temperature < settings.limits.undertemperature.limit) {
        undertemperature_limited = true;
      }
      else if(state.temperature > settings.limits.undertemperature.limit + settings.limits.undertemperature.hysteresis) {
        undertemperature_limited = false;
      }
    }
    else {
      undertemperature_limited = false;
    }

    // Outside the temperatures it is allowed to switch in, the socket is off
    // whatever the mode asks for, at once. The least times, in seconds, only
    // hold back a switch the mode itself asks for.
    const bool limited = overtemperature_limited || undertemperature_limited;
    const uint8_t wanted = limited ? 0 : output;

    if(settings.limits.time.enabled && !limited && wanted != out_relais.get()) {
      const TickType_t now = xTaskGetTickCount();
      const TickType_t least = pdMS_TO_TICKS(1000.0f * (wanted != 0 ? settings.limits.time.min_off : settings.limits.time.min_on));
      if(now - (wanted != 0 ? last_turn_off : last_turn_on) <= least) {
        return;
      }
    }

    switchRelay(wanted);
  }

  void PlugController::switchRelay(uint8_t value) {
    if(value != out_relais.get()) {
      (value != 0 ? last_turn_on : last_turn_off) = xTaskGetTickCount();
    }
    out_relais.set(value);
  }

  PlugController::PlugController(Fridgecloud& cloud) :
    cloud(cloud),
    out_relais(PIN_RELAIS),
    heater_day_pid(HEATER_PID_P, HEATER_PID_I, HEATER_PID_D),
    heater_night_pid(HEATER_PID_P, HEATER_PID_I, HEATER_PID_D),
    sht21(SHTSensor::SHTSensorType::SHT4X),
    daisymaster(state.temperature, state.humidity, state.co2, state.sensor_type)
  {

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

  void PlugController::loadSettings(const String& settings_json) {
    PlugControllerSettings new_settings;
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
      loadIfAvaliable(new_settings.workmode, doc["workmode"]);
      loadIfAvaliable(new_settings.usedaynight, doc["usedaynight"]);
      loadIfAvaliable(new_settings.daynight.day, doc["daynight"]["day"]);
      loadIfAvaliable(new_settings.daynight.night, doc["daynight"]["night"]);

      for(auto timeframe : doc["timer"]["timeframes"].as<JsonArray>()) {
        new_settings.timer.timeframes.push_back({timeframe["ontime"], timeframe["duration"]});
      }

      loadIfAvaliable(new_settings.heater.day.on, doc["heater"]["day"]["on"]);
      loadIfAvaliable(new_settings.heater.day.off, doc["heater"]["day"]["off"]);
      loadIfAvaliable(new_settings.heater.night.on, doc["heater"]["night"]["on"]);
      loadIfAvaliable(new_settings.heater.night.off, doc["heater"]["night"]["off"]);

      loadIfAvaliable(new_settings.cooler.day.on, doc["cooler"]["day"]["on"]);
      loadIfAvaliable(new_settings.cooler.day.off, doc["cooler"]["day"]["off"]);
      loadIfAvaliable(new_settings.cooler.night.on, doc["cooler"]["night"]["on"]);
      loadIfAvaliable(new_settings.cooler.night.off, doc["cooler"]["night"]["off"]);

      loadIfAvaliable(new_settings.humidify.day.on, doc["humidify"]["day"]["on"]);
      loadIfAvaliable(new_settings.humidify.day.off, doc["humidify"]["day"]["off"]);
      loadIfAvaliable(new_settings.humidify.night.on, doc["humidify"]["night"]["on"]);
      loadIfAvaliable(new_settings.humidify.night.off, doc["humidify"]["night"]["off"]);

      loadIfAvaliable(new_settings.dehumidify.day.on, doc["dehumidify"]["day"]["on"]);
      loadIfAvaliable(new_settings.dehumidify.day.off, doc["dehumidify"]["day"]["off"]);
      loadIfAvaliable(new_settings.dehumidify.night.on, doc["dehumidify"]["night"]["on"]);
      loadIfAvaliable(new_settings.dehumidify.night.off, doc["dehumidify"]["night"]["off"]);

      loadIfAvaliable(new_settings.co2.mode, doc["co2"]["mode"]);
      loadIfAvaliable(new_settings.co2.period, doc["co2"]["period"]);
      // The dosing divides by the period; none at all is read as one left out.
      if(new_settings.co2.period == 0) {
        new_settings.co2.period = PlugControllerSettings().co2.period;
      }
      loadIfAvaliable(new_settings.co2.duration, doc["co2"]["duration"]);
      loadIfAvaliable(new_settings.co2.on, doc["co2"]["on"]);
      loadIfAvaliable(new_settings.co2.off, doc["co2"]["off"]);

      loadIfAvaliable(new_settings.limits.overtemperature.enabled, doc["limits"]["overtemperature"]["enabled"]);
      loadIfAvaliable(new_settings.limits.overtemperature.limit, doc["limits"]["overtemperature"]["limit"]);
      loadIfAvaliable(new_settings.limits.overtemperature.hysteresis, doc["limits"]["overtemperature"]["hysteresis"]);
      loadIfAvaliable(new_settings.limits.undertemperature.enabled, doc["limits"]["undertemperature"]["enabled"]);
      loadIfAvaliable(new_settings.limits.undertemperature.limit, doc["limits"]["undertemperature"]["limit"]);
      loadIfAvaliable(new_settings.limits.undertemperature.hysteresis, doc["limits"]["undertemperature"]["hysteresis"]);
      loadIfAvaliable(new_settings.limits.time.enabled, doc["limits"]["time"]["enabled"]);
      loadIfAvaliable(new_settings.limits.time.min_off, doc["limits"]["time"]["min_off"]);
      loadIfAvaliable(new_settings.limits.time.min_on, doc["limits"]["time"]["min_on"]);

      loadIfAvaliable(new_settings.fan, doc["fan"]);
    }

    Serial.printf("#################################################\n\r");
    Serial.printf("new_settings.workmode: %s\n\r", new_settings.workmode);
    Serial.printf("new_settings.usedaynight: %s\n\r", new_settings.usedaynight ? "YES" : "NO");
    Serial.printf("new_settings.daynight.day: %lu\n\r", new_settings.daynight.day);
    Serial.printf("new_settings.daynight.night: %lu\n\r", new_settings.daynight.night);
    for(auto timeframe : new_settings.timer.timeframes) {
      Serial.printf("on-time: %lu\n\r", timeframe.ontime);
      Serial.printf("duration: %lu\n\r", timeframe.duration);
    }
    Serial.printf("new_settings.heater.day.on: %.0f\n\r", new_settings.heater.day.on);
    Serial.printf("new_settings.heater.day.off: %.0f\n\r", new_settings.heater.day.off);
    Serial.printf("new_settings.heater.night.on: %.0f\n\r", new_settings.heater.night.on);
    Serial.printf("new_settings.heater.night.off: %.0f\n\r", new_settings.heater.night.off);
    Serial.printf("new_settings.cooler.day.on: %.0f\n\r", new_settings.cooler.day.on);
    Serial.printf("new_settings.cooler.day.off: %.0f\n\r", new_settings.cooler.day.off);
    Serial.printf("new_settings.cooler.night.on: %.0f\n\r", new_settings.cooler.night.on);
    Serial.printf("new_settings.cooler.night.off: %.0f\n\r", new_settings.cooler.night.off);
    Serial.printf("new_settings.humidify.day.on: %.0f\n\r", new_settings.humidify.day.on);
    Serial.printf("new_settings.humidify.day.off: %.0f\n\r", new_settings.humidify.day.off);
    Serial.printf("new_settings.humidify.night.on: %.0f\n\r", new_settings.humidify.night.on);
    Serial.printf("new_settings.humidify.night.off: %.0f\n\r", new_settings.humidify.night.off);
    Serial.printf("new_settings.dehumidify.day.on: %.0f\n\r", new_settings.dehumidify.day.on);
    Serial.printf("new_settings.dehumidify.day.off: %.0f\n\r", new_settings.dehumidify.day.off);
    Serial.printf("new_settings.dehumidify.night.on: %.0f\n\r", new_settings.dehumidify.night.on);
    Serial.printf("new_settings.dehumidify.night.off: %.0f\n\r", new_settings.dehumidify.night.off);
    Serial.printf("new_settings.co2.mode:  %s\n\r", new_settings.co2.mode);
    Serial.printf("new_settings.co2.period: %lu\n\r", new_settings.co2.period);
    Serial.printf("new_settings.co2.duration: %lu\n\r", new_settings.co2.duration);
    Serial.printf("new_settings.co2.on: %.0f\n\r", new_settings.co2.on);
    Serial.printf("new_settings.co2.off: %.0f\n\r", new_settings.co2.off);
    Serial.printf("new_settings.limits.overtemperature.enabled: %s\n\r", new_settings.limits.overtemperature.enabled ? "YES" : "NO");
    Serial.printf("new_settings.limits.overtemperature.limit: %.0f\n\r", new_settings.limits.overtemperature.limit);
    Serial.printf("new_settings.limits.overtemperature.hysteresis: %.0f\n\r", new_settings.limits.overtemperature.hysteresis);
    Serial.printf("new_settings.limits.undertemperature.enabled: %s\n\r", new_settings.limits.undertemperature.enabled ? "YES" : "NO");
    Serial.printf("new_settings.limits.undertemperature.limit: %.0f\n\r", new_settings.limits.undertemperature.limit);
    Serial.printf("new_settings.limits.undertemperature.hysteresis: %.0f\n\r", new_settings.limits.undertemperature.hysteresis);
    Serial.printf("new_settings.limits.time.enabled: %s\n\r", new_settings.limits.time.enabled ? "YES" : "NO");
    Serial.printf("new_settings.limits.time.min_off: %.0f\n\r", new_settings.limits.time.min_off);
    Serial.printf("new_settings.limits.time.min_on: %.0f\n\r", new_settings.limits.time.min_on);
    Serial.printf("#################################################\n\r");

    settings = new_settings;
  }

  std::string PlugController::serializeSettings() {
    DynamicJsonDocument doc(2048);

    DynamicJsonDocument array_doc(1024);
    doc["timer"]["timeframes"] = array_doc.to<JsonArray>();
    for(auto timeframe : settings.timer.timeframes) {
      DynamicJsonDocument timeframe_doc(256);
      timeframe_doc["ontime"] = timeframe.ontime;
      timeframe_doc["duration"] = timeframe.duration;
      doc["timer"]["timeframes"].add(timeframe_doc);
    }

    doc["workmode"] = settings.workmode;
    doc["usedaynight"] = settings.usedaynight;
    doc["daynight"]["day"] = settings.daynight.day;
    doc["daynight"]["night"] = settings.daynight.night;
    doc["heater"]["day"]["on"] = settings.heater.day.on;
    doc["heater"]["day"]["off"] = settings.heater.day.off;
    doc["heater"]["night"]["on"] = settings.heater.night.on;
    doc["heater"]["night"]["off"] = settings.heater.night.off;
    doc["cooler"]["day"]["on"] = settings.cooler.day.on;
    doc["cooler"]["day"]["off"] = settings.cooler.day.off;
    doc["cooler"]["night"]["on"] = settings.cooler.night.on;
    doc["cooler"]["night"]["off"] = settings.cooler.night.off;
    doc["humidify"]["day"]["on"] = settings.humidify.day.on;
    doc["humidify"]["day"]["off"] = settings.humidify.day.off;
    doc["humidify"]["night"]["on"] = settings.humidify.night.on;
    doc["humidify"]["night"]["off"] = settings.humidify.night.off;
    doc["dehumidify"]["day"]["on"] = settings.dehumidify.day.on;
    doc["dehumidify"]["day"]["off"] = settings.dehumidify.day.off;
    doc["dehumidify"]["night"]["on"] = settings.dehumidify.night.on;
    doc["dehumidify"]["night"]["off"] = settings.dehumidify.night.off;
    doc["co2"]["mode"] = settings.co2.mode;
    doc["co2"]["period"] = settings.co2.period;
    doc["co2"]["duration"] = settings.co2.duration;
    doc["co2"]["on"] = settings.co2.on;
    doc["co2"]["off"] = settings.co2.off;

    doc["limits"]["overtemperature"]["enabled"] = settings.limits.overtemperature.enabled;
    doc["limits"]["overtemperature"]["limit"] = settings.limits.overtemperature.limit;
    doc["limits"]["overtemperature"]["hysteresis"] = settings.limits.overtemperature.hysteresis;
    doc["limits"]["undertemperature"]["enabled"] = settings.limits.undertemperature.enabled;
    doc["limits"]["undertemperature"]["limit"] = settings.limits.undertemperature.limit;
    doc["limits"]["undertemperature"]["hysteresis"] = settings.limits.undertemperature.hysteresis;
    doc["limits"]["time"]["enabled"] = settings.limits.time.enabled;
    doc["limits"]["time"]["min_off"] = settings.limits.time.min_off;
    doc["limits"]["time"]["min_on"] = settings.limits.time.min_on;

    if(settings.workmode == PlugControllerSettings::MODE_CO2) {
      doc["fan"] = settings.fan;
    }
    else {
      doc["fan"] = "";
    }

    std::stringstream stream;
    serializeJson(doc, stream);
    return stream.str();
  }

  // A setting saved unchanged writes nothing: an editor saves on a press,
  // and a button that presses itself must not wear the flash out or upload
  // the same document over and over.
  void PlugController::saveAndUploadSettings() {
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

  void PlugController::init() {
    char errorString[200];
    uint8_t errorcode;

    out_relais.set(0);

    auto saved_settings = fg::settings().getStr("config");
    loadSettings(saved_settings.c_str());
    saved_config = serializeSettings();

    // The cloud offers the protections only to a build that keeps to them.
    cloud.log("hardware-info:protections=on");

    cloud.reportConfigWith([this]() { return serializeSettings(); });

    cloud.onConfig([&](const String & payload) {
      Serial.println("received new configuration");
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
      // The grow standing in the place, for the grow screens.
      if(!grow::handleCommand(command)) {
        wifiHandleTerpCamCommand(command);
      }
    });

    wifiAddCapability(grow::CAP);
    wifiInitTerpCamCloudReporting(&cloud);

    cloud.onUpdate([&](bool updating) {
      if(updating) {
        // Nothing regulates during the download, so nothing stays on.
        switchRelay(0);
      }
    });

    cloud.onControl([&](std::pair<std::string, std::string> output) {
      if(settings.mqttcontrol) {
        if(output.first == std::string("relais")) {
          state.out = atof(output.second.c_str());
          switchRelay(state.out > 0.5 ? 1 : 0);
        }
      }
    });

    Wire.begin(PIN_SDA, PIN_SCL);

    sntp_setoperatingmode(SNTP_OPMODE_POLL);
    sntp_setservername(0, "pool.ntp.org");
    sntp_init();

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

    Wire.end();
    initSensor();
    Wire.begin(PIN_SDA, PIN_SCL);

    Serial.println("Waiting for first measurement... (5 sec)");

    co2_inject_start = xTaskGetTickCount() + CO2_INJECT_DELAY;

    daisymaster.init(PIN_SLAVE_I2CSDA, PIN_SLAVE_I2CSCL, SLAVE_I2C_FRQ);
  }

  bool PlugController::initSensor() {
    Wire.begin(PIN_SENSOR_I2CSDA, PIN_SENSOR_I2CSCL, SENSOR_I2C_FRQ);
    bool found_sensor = false;

    auto time = xTaskGetTickCount();

    if (sht21.init(Wire)) {
      Serial.print("init(): success\n");
      state.sensor_type = SENSOR_TYPE_SHT;
      sht21.setAccuracy(SHTSensor::SHT_ACCURACY_MEDIUM); // only supported by SHT3x
      Serial.println("FOUND SHT SENSOR");
      found_sensor = true;
    }

    Serial.print("SHT DELAY: ");
    Serial.println(xTaskGetTickCount() - time);
    time = xTaskGetTickCount();

    if(!found_sensor) {
      Wire.flush();
      scd4x.begin(Wire);
      Wire.beginTransmission(SCD4X_I2C_ADDRESS);
      if (Wire.endTransmission() == 0) {
        unsigned  error = scd4x.stopPeriodicMeasurement();
        found_sensor = true;

        if (error) {
          Serial.println("Error trying to execute stopPeriodicMeasurement(): ");
          found_sensor = false;
        }
        else {
          error = scd4x.setAutomaticSelfCalibration(0);
          if (error) {
            Serial.println("Error trying to execute setAutomaticSelfCalibration(): ");
            found_sensor = false;
          }
          else {
            error = scd4x.startPeriodicMeasurement();
            if (error) {
              Serial.println("Error trying to execute startPeriodicMeasurement(): ");
              found_sensor = false;
            }
            last_scd_sample = xTaskGetTickCount();
          }
        }
      }

      if(found_sensor) {
        state.sensor_type = SENSOR_TYPE_SCD;
      }
    }

    Serial.printf("SCD DELAY: ");
    Serial.println(xTaskGetTickCount() - time);
    time = xTaskGetTickCount();

    if(!found_sensor) {
      daisyslave.init(Wire);
      if(daisyslave.read()) {
        state.sensor_type = SENSOR_TYPE_SLAVE;
        found_sensor = true;
        Serial.println("FOUND I2C MASTER SENSOR");
      }
    }

    Serial.printf("SLAVE DELAY: ");
    Serial.println(xTaskGetTickCount() - time);
    time = xTaskGetTickCount();

    Wire.end();
    return found_sensor;
  }

  void PlugController::fastloop() {
    if(tickPassed(heater_turn_off)) {
      // out_heater.set(0);
    }
    if(testmode_duration == 0) {
      if(tickPassed(co2_inject_start + CO2_INJECT_DURATION)) {
        // out_co2.set(0);
      }
    }
  }

  void PlugController::loop() {
    grow::loop(cloud);
    updateSensors();
    checkDayCycle();

    if(testmode_duration > 0) {
      testmode_duration--;
      Serial.println("TESTMODE ACTIVE!");
    }
    else if(settings.mqttcontrol) {
      Serial.println("Direct control mode active");;

      if(tickPassed(directmode_timer)) {
        Serial.println("DIRECTMODE TIMEOUT! REVERTING!");
        auto saved_settings = fg::settings().getStr("config");
        loadSettings(saved_settings.c_str());
      }
    }
    else if(sensors_valid == false) {
      if(settings.workmode == PlugControllerSettings::MODE_TIMER) {
        Serial.println("MODE TIMER");
        controlTimer();
      }
      else {
        Serial.println("MODE OFF");
        switchRelay(0);
      }
    }
    else {
      if(settings.workmode == PlugControllerSettings::MODE_CO2) {
        Serial.println("MODE CO2");
        controlCo2();
      }
      else if(settings.workmode == PlugControllerSettings::MODE_COOL) {
        Serial.println("MODE COOL");
        controlCooler();
      }
      else if(settings.workmode == PlugControllerSettings::MODE_DEHUMIDIFY) {
        Serial.println("MODE DEHUMIDIFY");
        controlDehumidifier();
      }
      else if(settings.workmode == PlugControllerSettings::MODE_HEAT) {
        Serial.println("MODE HEAT");
        controlHeater();
      }
      else if(settings.workmode == PlugControllerSettings::MODE_HUMIDIFY) {
        Serial.println("MODE HUMIDIFY");
        controlHumidifier();
      }
      else if(settings.workmode == PlugControllerSettings::MODE_TIMER) {
        Serial.println("MODE TIMER");
        controlTimer();
      }
      else {
        Serial.println("MODE OFF");
        switchRelay(0);
      }
    }



    Serial.printf("%s T:%.2f°C H:%.0f%% CO2:%.0fppm OUT:%s\n\r",
      state.is_day ? "DAY" : "NIGHT", state.temperature, state.humidity, state.co2, out_relais.get() ? "ON" : "OFF");

    // Stack-allocated so this hot per-tick document never hits the heap
    // allocator. Capacity is sized for the keys populated below — bump it
    // (and the JSON_OBJECT_SIZE() terms) whenever a new field is added.
    StaticJsonDocument<
        JSON_OBJECT_SIZE(2)   // top: sensors, outputs
      + JSON_OBJECT_SIZE(4)   // sensors: temperature, humidity, co2, sensor_type
      + JSON_OBJECT_SIZE(1)   // outputs: relais
      + 32                    // small headroom
    > status;

    state.out = out_relais.get();

    // Without a valid reading `state` holds 0 or a value from before: neither
    // is the air, so neither is sent.
    JsonObject sensors = status.createNestedObject("sensors");
    if(sensors_valid) {
      sensors["temperature"] = state.temperature;
      sensors["humidity"] = state.humidity;
      sensors["co2"] = state.co2;
    }
    sensors["sensor_type"] = state.sensor_type;

    status["outputs"]["relais"] = state.out;

    cloud.updateStatus(status);


    if (sntp_get_sync_status()) {
      printf("got time from sntp server\n");
      time_t now;
      struct tm timeinfo;
      time(&now);
      MCP7940.adjust(now);
    }
  }

  std::array<const char*, 8> modes = {
    PlugControllerSettings::MODE_OFF,
    PlugControllerSettings::MODE_HEAT,
    PlugControllerSettings::MODE_COOL,
    PlugControllerSettings::MODE_HUMIDIFY,
    PlugControllerSettings::MODE_DEHUMIDIFY,
    PlugControllerSettings::MODE_CO2,
    PlugControllerSettings::MODE_TIMER,
    PlugControllerSettings::MODE_WATERING
  };

  std::array<const char*, 8> co2modes = {
    PlugControllerSettings::CO2MODE_CONST,
    PlugControllerSettings::CO2MODE_PERIODIC,
  };

  void PlugController::initSettingsMenu(UserInterface* ui) {

    auto editClock = [ui, this]() {
      showClockEditor(ui, &state.timeofday, [](time_t changed) { MCP7940.adjust(DateTime((uint32_t)changed)); });
    };

    auto menu = ui->push<SelectMenu>(tr(Text::MENU));

    menu->addBack(ui);
    addGrowRow(menu, ui);

    menu->addOption(tr(Text::CONTROL_MODE), ICON8_GEAR, [ui, this](){
      int mode = 0;
      for(int i = 0; i < modes.size(); i++) {
        if(settings.workmode == modes[i]) {
          mode = i;
          break;
        }
      }
      const std::vector<std::string> names{tr(Text::PLUG_MODE_OFF), tr(Text::HEATER), tr(Text::COOLER), tr(Text::HUMIDIFIER), tr(Text::DEHUMIDIFIER), tr(Text::PLUG_MODE_CO2), tr(Text::PLUG_MODE_TIMER)};
      // A mode the list does not show (watering, or one this firmware does
      // not know) opens on the first, "aus": pressed through it would switch
      // the socket off.
      const bool shown = settings.workmode == modes[mode] && (size_t)mode < names.size();

      // Its own pointer for the callback: only a press without a turn keeps the mode.
      auto picker = std::make_shared<SelectInput*>(nullptr);
      *picker = ui->push<SelectInput>(tr(Text::CONTROL_MODE), shown ? mode : 0, names, [ui, this, shown, picker](uint32_t mode) {
        if(!shown && !(*picker)->changed) {
          ui->pop();
          return;
        }

        settings.workmode = modes[mode];
        Serial.print("MODE:");
        Serial.println(settings.workmode);
        ui->pop();
        ui->pop();
        initSettingsMenu(ui);
        saveAndUploadSettings();
      });
      // The mode in force is not among the choices: none is ticked.
      if(!shown) (*picker)->markCurrent(false);
    });

    if(settings.workmode != PlugControllerSettings::MODE_OFF && settings.workmode != PlugControllerSettings::MODE_TIMER) {
      menu->addOption(tr(Text::USE_DAY_NIGHT), ICON8_GEAR, [ui, this](){
        ui->push<SelectInput>(tr(Text::USE_DAY_NIGHT), settings.usedaynight ? 0 : 1, std::vector<std::string>{tr(Text::YES_UPPER), tr(Text::NO_UPPER)}, [ui, this](uint32_t daynight) {

          settings.usedaynight = daynight == 0;
          ui->pop();
          ui->pop();
          initSettingsMenu(ui);
          saveAndUploadSettings();
        });
      });

      if(settings.usedaynight) {
        menu->addOption(tr(Text::SYSTEM_TIME_UTC), ICON8_SUN, editClock);

        menu->addOption(tr(Text::DAYRISE_UTC), ICON8_SUN, [ui, this](){
          ui->push<TimeEntry>(tr(Text::DAYRISE_UTC), settings.daynight.day, [ui, this](uint32_t value) {
            settings.daynight.day = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::NIGHTFALL_UTC), ICON8_MOON, [ui, this](){
          ui->push<TimeEntry>(tr(Text::NIGHTFALL_UTC), settings.daynight.night, [ui, this](uint32_t value) {
            settings.daynight.night = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }
    }

    if(settings.workmode == PlugControllerSettings::MODE_HEAT) {

      if(settings.usedaynight) {
        menu->addOption(tr(Text::ON_POINT_DAY), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_DAY), settings.heater.day.on, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.heater.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_DAY), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_DAY), settings.heater.day.off, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.heater.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::ON_POINT_NIGHT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_NIGHT), settings.heater.night.on, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.heater.night.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_NIGHT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_NIGHT), settings.heater.night.off, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.heater.night.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }
      else {
        menu->addOption(tr(Text::ON_POINT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT), settings.heater.day.on, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.heater.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT), settings.heater.day.off, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.heater.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }

    }

    if(settings.workmode == PlugControllerSettings::MODE_COOL) {

      if(settings.usedaynight) {
        menu->addOption(tr(Text::ON_POINT_DAY), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_DAY), settings.cooler.day.on, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.cooler.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_DAY), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_DAY), settings.cooler.day.off, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.cooler.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::ON_POINT_NIGHT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_NIGHT), settings.cooler.night.on, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.cooler.night.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_NIGHT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_NIGHT), settings.cooler.night.off, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.cooler.night.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }
      else {
        menu->addOption(tr(Text::ON_POINT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT), settings.cooler.day.on, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.cooler.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT), ICON8_THERMO, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT), settings.cooler.day.off, "C", 0, 40, 1, 0, [ui, this](float value) {
            settings.cooler.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }

    }

    if(settings.workmode == PlugControllerSettings::MODE_HUMIDIFY) {

      if(settings.usedaynight) {
        menu->addOption(tr(Text::ON_POINT_DAY), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_DAY), settings.humidify.day.on, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.humidify.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_DAY), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_DAY), settings.humidify.day.off, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.humidify.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::ON_POINT_NIGHT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_NIGHT), settings.humidify.night.on, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.humidify.night.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_NIGHT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_NIGHT), settings.humidify.night.off, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.humidify.night.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }
      else {
        menu->addOption(tr(Text::ON_POINT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT), settings.humidify.day.on, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.humidify.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT), settings.humidify.day.off, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.humidify.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }

    }

    if(settings.workmode == PlugControllerSettings::MODE_DEHUMIDIFY) {

      if(settings.usedaynight) {
        menu->addOption(tr(Text::ON_POINT_DAY), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_DAY), settings.dehumidify.day.on, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.dehumidify.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_DAY), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_DAY), settings.dehumidify.day.off, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.dehumidify.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::ON_POINT_NIGHT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT_NIGHT), settings.dehumidify.night.on, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.dehumidify.night.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT_NIGHT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT_NIGHT), settings.dehumidify.night.off, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.dehumidify.night.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }
      else {
        menu->addOption(tr(Text::ON_POINT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::ON_POINT), settings.dehumidify.day.on, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.dehumidify.day.on = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::OFF_POINT), ICON8_DROP, [ui, this](){
          ui->push<FloatInput>(tr(Text::OFF_POINT), settings.dehumidify.day.off, "%", 0, 100, 1, 0, [ui, this](float value) {
            settings.dehumidify.day.off = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }
    }

    if(settings.workmode == PlugControllerSettings::MODE_CO2) {

      menu->addOption(tr(Text::CO2_MODE), ICON8_GEAR, [ui, this](){
        int co2mode = 0;
        for(int i = 0; i < co2modes.size(); i++) {
          if(settings.co2.mode == co2modes[i]) {
            co2mode = i;
            break;
          }
        }
        ui->push<SelectInput>(tr(Text::CO2_MODE), co2mode, std::vector<std::string>{tr(Text::CONSTANT), tr(Text::PERIODIC)}, [ui, this](uint32_t mode) {
          settings.co2.mode = co2modes[mode];
          ui->pop();
          ui->pop();
          initSettingsMenu(ui);
          saveAndUploadSettings();
        });
      });

      if(settings.co2.mode == PlugControllerSettings::CO2MODE_PERIODIC) {
        menu->addOption(tr(Text::PERIOD), ICON8_GEAR, [ui, this](){
          ui->push<FloatInput>(tr(Text::PERIOD), settings.co2.period, "min", 1, 120, 1, 0, [ui, this](float value) {
            settings.co2.period = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });

        menu->addOption(tr(Text::DURATION), ICON8_GEAR, [ui, this](){
          ui->push<FloatInput>(tr(Text::DURATION), settings.co2.duration, "min", 0, 60, 1, 0, [ui, this](float value) {
            settings.co2.duration = value;
            saveAndUploadSettings();
            ui->pop();
          });
        });
      }

      menu->addOption(tr(Text::ON_POINT), ICON8_GEAR, [ui, this](){
        ui->push<FloatInput>(tr(Text::ON_POINT), settings.co2.on, "", 0, 2000, 50, 0, [ui, this](float value) {
          settings.co2.on = value;
          saveAndUploadSettings();
          ui->pop();
        });
      });

      menu->addOption(tr(Text::OFF_POINT), ICON8_GEAR, [ui, this](){
        ui->push<FloatInput>(tr(Text::OFF_POINT), settings.co2.off, "", 0, 2000, 50, 0, [ui, this](float value) {
          settings.co2.off = value;
          saveAndUploadSettings();
          ui->pop();
        });
      });
    }

    if(settings.workmode == PlugControllerSettings::MODE_TIMER) {
      menu->addOption(tr(Text::SYSTEM_TIME_UTC), ICON8_SUN, editClock);

      menu->addOption(tr(Text::TIMESLOTS), ICON8_GEAR, [ui, this](){
        auto menu = ui->push<SelectMenu>(tr(Text::TIMESLOTS));

        menu->addBack(ui);

        for(size_t slot = 0; slot < settings.timer.timeframes.size(); slot++) {

          char time_name[128];
          char duration_name[128];
          sprintf(time_name, tr(Text::ON_TIME_N), (unsigned)slot + 1);
          sprintf(duration_name, tr(Text::DURATION_N), (unsigned)slot + 1);

          menu->addOption(time_name, ICON8_GEAR, [ui, this, time_name, slot](){
            auto timeframe = timerslot(slot);
            if(!timeframe) return;
            ui->push<TimeEntry>(time_name, timeframe->ontime, [ui, this, slot](uint32_t value) {
              if(auto timeframe = timerslot(slot)) {
                timeframe->ontime = value;
                saveAndUploadSettings();
              }
              ui->pop();
            });
          });

          menu->addOption(duration_name, ICON8_GEAR, [ui, this, duration_name, slot](){
            auto timeframe = timerslot(slot);
            if(!timeframe) return;
            ui->push<FloatInput>(duration_name, timeframe->duration, "min", 0, 1080, 1, 0, [ui, this, slot](float value) {
              if(auto timeframe = timerslot(slot)) {
                timeframe->duration = value;
                saveAndUploadSettings();
              }
              ui->pop();
            });
          });
        }

        if(settings.timer.timeframes.size() < MAX_TIMEFRAMES) {
          menu->addOption(tr(Text::ADD), ICON8_GEAR, [ui, this](){
            if(settings.timer.timeframes.size() < MAX_TIMEFRAMES) {
              settings.timer.timeframes.push_back({36000, 10});
              saveAndUploadSettings();
            }
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });
        }

        if(settings.timer.timeframes.size() > 0) {
          menu->addOption(tr(Text::REMOVE), ICON8_GEAR, [ui, this](){
            if(!settings.timer.timeframes.empty()) {
              settings.timer.timeframes.pop_back();
              saveAndUploadSettings();
            }
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });
        }
      });
    }

    menu->addOption(tr(Text::PROJECTIONS), ICON8_GEAR, [ui, this](){
      auto menu = ui->push<SelectMenu>(tr(Text::PROJECTIONS));

      menu->addBack(ui);

      menu->addOption(tr(Text::OVERTEMPERATURE), ICON8_GEAR, [ui, this](){
        auto menu = ui->push<SelectMenu>(tr(Text::OVERTEMPERATURE));

        menu->addBack(ui);

        if(settings.limits.overtemperature.enabled) {
          menu->addOption(tr(Text::DISABLE), ICON8_GEAR, [ui, this](){
            settings.limits.overtemperature.enabled = false;
            saveAndUploadSettings();
            ui->pop();
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });

          menu->addOption(tr(Text::LIMIT_LABEL), ICON8_THERMO, [ui, this](){
            ui->push<FloatInput>(tr(Text::LIMIT_LABEL), settings.limits.overtemperature.limit, "C", 0, 40, 1, 0, [ui, this](float value) {
              settings.limits.overtemperature.limit = value;
              saveAndUploadSettings();
              ui->pop();
            });
          });

          menu->addOption(tr(Text::HYSTERESIS), ICON8_THERMO, [ui, this](){
            ui->push<FloatInput>(tr(Text::HYSTERESIS), settings.limits.overtemperature.hysteresis, "C", 0, 10, 1, 0, [ui, this](float value) {
              settings.limits.overtemperature.hysteresis = value;
              saveAndUploadSettings();
              ui->pop();
            });
          });
        }
        else {
          menu->addOption(tr(Text::ENABLE), ICON8_GEAR, [ui, this](){
            settings.limits.overtemperature.enabled = true;
            saveAndUploadSettings();
            ui->pop();
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });
        }
      });

      menu->addOption(tr(Text::UNDERTEMPERATURE), ICON8_GEAR, [ui, this](){
        auto menu = ui->push<SelectMenu>(tr(Text::UNDERTEMPERATURE));

        menu->addBack(ui);

        if(settings.limits.undertemperature.enabled) {
          menu->addOption(tr(Text::DISABLE), ICON8_GEAR, [ui, this](){
            settings.limits.undertemperature.enabled = false;
            saveAndUploadSettings();
            ui->pop();
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });

          menu->addOption(tr(Text::LIMIT_LABEL), ICON8_THERMO, [ui, this](){
            ui->push<FloatInput>(tr(Text::LIMIT_LABEL), settings.limits.undertemperature.limit, "C", 0, 40, 1, 0, [ui, this](float value) {
              settings.limits.undertemperature.limit = value;
              saveAndUploadSettings();
              ui->pop();
            });
          });

          menu->addOption(tr(Text::HYSTERESIS), ICON8_THERMO, [ui, this](){
            ui->push<FloatInput>(tr(Text::HYSTERESIS), settings.limits.undertemperature.hysteresis, "C", 0, 10, 1, 0, [ui, this](float value) {
              settings.limits.undertemperature.hysteresis = value;
              saveAndUploadSettings();
              ui->pop();
            });
          });
        }
        else {
          menu->addOption(tr(Text::ENABLE), ICON8_GEAR, [ui, this](){
            settings.limits.undertemperature.enabled = true;
            saveAndUploadSettings();
            ui->pop();
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });
        }
      });

      menu->addOption(tr(Text::TIMELIMITS), ICON8_GEAR, [ui, this](){
        auto menu = ui->push<SelectMenu>(tr(Text::TIMELIMITS));

        menu->addBack(ui);

        if(settings.limits.time.enabled) {
          menu->addOption(tr(Text::DISABLE), ICON8_GEAR, [ui, this](){
            settings.limits.time.enabled = false;
            saveAndUploadSettings();
            ui->pop();
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });

          menu->addOption(tr(Text::MIN_ON_TIME), ICON8_THERMO, [ui, this](){
            ui->push<FloatInput>(tr(Text::MIN_ON_TIME), settings.limits.time.min_on, "s", 0, 1800, 10, 0, [ui, this](float value) {
              settings.limits.time.min_on = value;
              saveAndUploadSettings();
              ui->pop();
            });
          });

          menu->addOption(tr(Text::MIN_OFF_TIME), ICON8_THERMO, [ui, this](){
            ui->push<FloatInput>(tr(Text::MIN_OFF_TIME), settings.limits.time.min_off, "s", 0, 1800, 10, 0, [ui, this](float value) {
              settings.limits.time.min_off = value;
              saveAndUploadSettings();
              ui->pop();
            });
          });
        }
        else {
          menu->addOption(tr(Text::ENABLE), ICON8_GEAR, [ui, this](){
            settings.limits.time.enabled = true;
            saveAndUploadSettings();
            ui->pop();
            ui->pop();
            ui->pop();
            initSettingsMenu(ui);
          });
        }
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

  void PlugController::initStatusMenu(UserInterface* ui) {
    ui->push<Dashboard>(&state.temperature, &state.humidity, &state.co2, &state.out, &state.sensor_type, &state.is_day, &settings.usedaynight, ui)
    ->onEnter([ui, this](){
      initSettingsMenu(ui);
    });
  }

}
