#include "fridge.h"
#include "dashboard.h"
#include "wifi.h"
#include "language.h"
#include "devicetime.h"
#include "rebootwatchdog.h"
#include "grow.h"
#include "growui.h"
#include <MCP7940.h>
#include <sstream>

#include "time.h"
#include "esp_sntp.h"
#include <esp_system.h>
#include <esp_timer.h>

const uint8_t  SPRINTF_BUFFER_SIZE{32};
MCP7940_Class MCP7940;
char          inputBuffer[32];

// A sensor fault is checked on every control pass, so the line that reports one
// is written when the fault appears and then no more often than this, however
// often it goes away and comes back. Without a floor a sensor flapping around
// its threshold writes a diary line every second for as long as it flaps.
static constexpr time_t SENSOR_FAULT_LOG_INTERVAL = 15 * 60;

// The same plausibility the reading path applies before it dates a sample: a
// clock below this has not been set by SNTP yet.
static constexpr time_t SENSOR_FAULT_CLOCK_SET = 1000000000;

// When each fault was last reported, in wall clock seconds. Wall clock because
// the tick count starts at zero again on every boot, and RTC memory because the
// interval has to outlive a restart: a panic, a watchdog or the connection
// watchdog's recovery reboot would otherwise let a device with a standing fault
// report it again on every boot. Power-on clears it, which is right - a device
// that was just switched on reports what it finds at once.
//
// RTC_NOINIT_ATTR, not RTC_DATA_ATTR: the bootloader loads .rtc.data afresh on
// every reset but a wake from deep sleep, which this device never sleeps in, so
// the stamps were back at zero after exactly the restarts they are kept for.
// .rtc_noinit is left alone on those, and holds garbage after a power cycle -
// hence the magic word, and the reset reason checked once per boot.
struct SensorFaultStamps {
  uint32_t magic;
  time_t fail_logged;
  time_t deviate_logged;
};
RTC_NOINIT_ATTR static SensorFaultStamps g_sensor_fault_stamps;
static constexpr uint32_t SENSOR_FAULT_STAMPS_KEPT = 0x53464c54UL;

static SensorFaultStamps& sensorFaultStamps() {
  static bool checked = false;
  if(!checked) {
    checked = true;
    const esp_reset_reason_t reason = esp_reset_reason();
    if(g_sensor_fault_stamps.magic != SENSOR_FAULT_STAMPS_KEPT || reason == ESP_RST_POWERON || reason == ESP_RST_BROWNOUT) {
      g_sensor_fault_stamps.magic = SENSOR_FAULT_STAMPS_KEPT;
      g_sensor_fault_stamps.fail_logged = 0;
      g_sensor_fault_stamps.deviate_logged = 0;
    }
  }
  return g_sensor_fault_stamps;
}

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
    return std::unique_ptr<AutomationController>(new FridgeController(cloud));
  }

  /**
   * Reports a sensor fault that has just appeared, unless one of its kind was
   * reported less than SENSOR_FAULT_LOG_INTERVAL ago. Each fault carries its
   * own last time, so a flapping sensor cannot silence the other one.
   *
   * Returns whether the fault has been accounted for. Without a clock the
   * interval cannot be measured and nothing is written: the fault is checked
   * again on the next pass, and a device whose clock is unset is discarding its
   * readings for the same reason, so it has nothing to say either way yet.
   */
  static bool logSensorFault(Fridgecloud& cloud, const char* message, time_t& last_logged) {
    time_t now = 0;
    time(&now);
    if(now < SENSOR_FAULT_CLOCK_SET) {
      return false;
    }
    // A clock corrected backwards would otherwise hold the line back for as
    // long as the correction was large.
    if(last_logged != 0 && now >= last_logged && now - last_logged < SENSOR_FAULT_LOG_INTERVAL) {
      return true;
    }
    cloud.log(message);
    last_logged = now;
    return true;
  }


  void FridgeController::updateSensors() {

    float temperature_sht, humidity_sht, temperature_scd, humidity_scd;
    uint16_t co2 = 0;
    char errorString[200];
    uint8_t error;

    bool sht_valid = false;
    bool scd_valid = false;
    static unsigned sht_fails = 0;
    static unsigned co2_fails = 0;
    static TickType_t last_co2_sample;

    Wire.flush();

    uint8_t tries = 0;
    for(; tries < 2; tries++) {
      if (sht21.readSample()) {
        temperature_sht = sht21.getTemperature();
        humidity_sht = sht21.getHumidity();
        humidity_sht = humidity_sht > 100.0 ? 100.0 : humidity_sht;
        break;
      }
    }
    if(tries >= 2) {
      Serial.println("failed to read from temperature/humidity sensor!!!");
      sht_fails++;
    }
    else {
      sht_valid = true;
      sht_fails = 0;
    }


    Wire.flush();

    for(uint8_t tries = 0; tries < 2; tries++) {

      uint16_t isDataReady = 0;
      error = scd4x.getDataReadyStatus(isDataReady);
      if (error) {
          Serial.println("Error trying to execute getDataReadyFlag(): ");
          continue;
      }
      if(isDataReady == 32774) {
        error = scd4x.readMeasurement(co2, temperature_scd, humidity_scd);
        if (error) {
            Serial.println("Error trying to execute readMeasurement(): ");
            co2_fails++;
            continue;
        } else if (co2 == 0) {
            Serial.println("Invalid sample detected, skipping.");
            co2_fails++;
            continue;
        } else {
            co2_avg.push(co2);
            state.co2 = co2_avg.avg();
            co2_fails = 0;
            last_co2_sample = xTaskGetTickCount();
            scd_valid = true;
          break;
        }
      }
    }

    if(xTaskGetTickCount() - last_co2_sample > 10000) {
      Serial.println("CO2 sensor timeout!");
      co2_fails++;
    }

    auto ntc1 = analogRead(PIN_NTC1);
    auto ntc2 = analogRead(PIN_NTC2);
    auto ntc3 = analogRead(PIN_NTC3);
    auto ntc4 = analogRead(PIN_NTC4);

    Serial.printf("NTCS: %2f %2f %2f %2f\n\r", ntcToTemp(ntc1), ntcToTemp(ntc2), ntcToTemp(ntc3), ntcToTemp(ntc4));
    Serial.printf("RAW: %u %u %u %u\n\r", ntc1, ntc2, ntc3, ntc4);

    heater_temp = ntcToTemp(ntc1);
    heater_temp = ntcToTemp(ntc2) > heater_temp ? ntcToTemp(ntc2) : heater_temp;
    heater_temp = ntcToTemp(ntc3) > heater_temp ? ntcToTemp(ntc3) : heater_temp;
    heater_temp = ntcToTemp(ntc4) > heater_temp ? ntcToTemp(ntc4) : heater_temp;

    if(sht_valid) {
      state.humidity = humidity_sht;
      state.temperature = temperature_sht;
    }

    bool sht_failed = sht_fails >= MAX_SENSOR_FAILS;

    if(scd_valid && sht_failed) {
      state.humidity = humidity_scd;
      state.temperature = temperature_scd;
    }
    else if(scd_valid) {
      if(temperature_scd > state.temperature + MAX_SENSOR_DEVIATION || temperature_scd < state.temperature - MAX_SENSOR_DEVIATION) {
        state.humidity = humidity_scd;
        state.temperature = temperature_scd;
        if(!sensor_deviation_seen) {
          sensor_deviation_seen = logSensorFault(cloud, "message-ext-sensor-deviate", sensorFaultStamps().deviate_logged);
        }
      }
      else {
        sensor_deviation_seen = false;
      }
    }

    // The fault is reported when it appears and not again until it has cleared
    // and returned. The flag is cleared by a working sensor and by nothing
    // else, so a sensor that stays broken costs one line rather than one per
    // pass.
    if(sht_failed) {
      if(!sensor_fail_seen) {
        sensor_fail_seen = logSensorFault(cloud, "message-ext-sensor-fail", sensorFaultStamps().fail_logged);
      }
    }
    else if(sht_valid) {
      sensor_fail_seen = false;
    }

    // A failed SHT is covered by the SCD4x readings above, so only a failed SCD4x leaves nothing to regulate on.
    sensors_valid = co2_fails < MAX_SENSOR_FAILS;
  }

  void FridgeController::checkDayCycle() {
    const int SECONDS_PER_DAY = 24 * 60 * 60;

    time_t now;
    struct tm * ptm;
    struct tm timeinfo;

    time(&now);
    ptm = gmtime ( &now );

    Serial.printf("[%02d:%02d:%02d] ", ptm->tm_hour, ptm->tm_min, ptm->tm_sec);

    state.timeofday = ptm->tm_sec + 60 * ptm->tm_min + 60 * 60 * ptm->tm_hour;

    if(settings.workmode == FridgeControllerSettings::MODE_FULL || settings.workmode == FridgeControllerSettings::MODE_EXP || settings.workmode == FridgeControllerSettings::MODE_SMALL || settings.workmode == FridgeControllerSettings::MODE_TEMP) {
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
    else {
      state.is_day = false;
    }

    if (state.is_day) {
      bool is_sunrise = settings.lights.sunrise > 0 && (state.timeofday + SECONDS_PER_DAY) < (settings.daynight.day + SECONDS_PER_DAY + settings.lights.sunrise * 60);
      bool is_sunset = settings.lights.sunset > 0 && (state.timeofday + SECONDS_PER_DAY) > (settings.daynight.night + SECONDS_PER_DAY - settings.lights.sunset * 60);

      if (is_sunrise) {
        state.sunrise_factor = static_cast<float>(state.timeofday - settings.daynight.day) / (settings.lights.sunrise * 60.0f);
      } else {
        state.sunrise_factor = 1;
      }

      if (is_sunset) {
        state.sunset_factor = static_cast<float>(settings.daynight.night - state.timeofday) / (settings.lights.sunset * 60.0f);
      } else {
        state.sunset_factor = 1;
      }

      state.sunrise_factor = state.sunrise_factor > 1.0f ? 1.0f : state.sunrise_factor;
      state.sunrise_factor = state.sunrise_factor < 0.0f ? 0.0f : state.sunrise_factor;
      state.sunset_factor = state.sunset_factor > 1.0f ? 1.0f : state.sunset_factor;
      state.sunset_factor = state.sunset_factor < 0.0f ? 0.0f : state.sunset_factor;

      if (settings.daynight.linearChange > 0 && state.sunrise_factor < 1.0f) {
        state.target_humidity = settings.night.humidity + (settings.day.humidity - settings.night.humidity) * state.sunrise_factor;
        state.target_temperature = settings.night.temperature + (settings.day.temperature - settings.night.temperature) * state.sunrise_factor;
      } else if (settings.daynight.linearChange > 0 && state.sunset_factor < 1.0f) {
        state.target_humidity = settings.night.humidity + (settings.day.humidity - settings.night.humidity) * state.sunset_factor;
        state.target_temperature = settings.night.temperature + (settings.day.temperature - settings.night.temperature) * state.sunset_factor;
      } else {
        state.target_humidity = settings.day.humidity;
        state.target_temperature = settings.day.temperature;
      }
    } else {
      state.sunrise_factor = 0;
      state.sunset_factor = 0;
      state.target_humidity = settings.night.humidity;
      state.target_temperature = settings.night.temperature;
    }
  }

  void FridgeController::controlCo2() {
    if (out_co2.get()) {
      state.out_co2 += xTaskGetTickCount() - co2_inject_start;
    }
    co2_inject_start = xTaskGetTickCount();

    if(state.is_day || settings.co2.night > 0) {
      if(tickPassed(co2_inject_end)) {
        if((co2_avg.avg() < settings.co2.target && !isPaused()) && (!state.is_day || settings.co2.sunsetOff <= 0 || state.sunset_factor >= 1)) {
          out_co2.set(1);
          co2_valve_close = co2_inject_start + co2_inject_count * CO2_INJECT_DURATION;
          co2_inject_count = co2_inject_count < CO2_INJECT_MAX_COUNT ? co2_inject_count * 2 : co2_inject_count;
        }
        else {
          co2_inject_count = co2_inject_count >= 2 ? co2_inject_count / 2 : 1;
        }
        co2_inject_end = xTaskGetTickCount() + CO2_INJECT_PERIOD;
      }
    }
    else {
      co2_inject_end = xTaskGetTickCount();
      co2_valve_close = 0;
      out_co2.set(0);
    }

    if(co2_avg.avg() > settings.co2.target + CO2_OVERSWING_ABORT) {
      co2_valve_close = 0;
      out_co2.set(0);
    }
  }

  void FridgeController::controlLight() {
    const int SECONDS_PER_DAY = 24 * 60 * 60;

    if(state.is_day) {

      static float light_current = 0.0f;

      float t_min = state.target_temperature + LIGHT_TEMP_HYST;
      float t_max = t_min + LIGHT_TEMP_HYST;

      float out;
      if (state.temperature > t_max + LIGHT_TEMP_OFF_OFFSET) {
        out = 0.0f;
      }
      else {
        out = 1.0f - (state.temperature - t_min) / (t_max - t_min) * (1.0f - LIGHT_MIN_DIM);
        if (out < LIGHT_MIN_DIM) out = LIGHT_MIN_DIM;
      }

      float max_out = 1.0f;
      if (isPaused()) {
          max_out = 0.15f;
      }
      else
      {
          if(state.sunrise_factor < 1) {
            max_out = state.sunrise_factor;
          }
          if(state.sunset_factor < 1) {
            max_out = state.sunset_factor;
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

      light_current = light_current > (settings.lights.limit / 100.0f) ? (settings.lights.limit / 100.0f) : light_current;

      state.out_light = light_current * 100.0f;
      out_light.set(255.0f * light_current);
    }
    else {
      state.out_light = 0;
      out_light.set(state.out_light);
    }
  }

  // Seconds since boot, from the 64-bit microsecond timer: it neither wraps
  // (uint32 seconds last 136 years) nor jumps with SNTP or a time set on the
  // device, and it has no midnight. The compressor's rest is kept on it, not on
  // state.timeofday: a stop at 23:59 UTC let the compressor start again at
  // 00:00, when the subtraction wrapped.
  uint32_t FridgeController::uptimeSeconds() {
    return (uint32_t)(esp_timer_get_time() / 1000000LL);
  }

  // Notes when the compressor's pin went off, whoever switched it: the
  // regulation, maintenance, mode off, the sensor failsafe, test mode, direct
  // control or switchLoadsOff() for pairing. Called at the start and the end of
  // every pass, so the next start of any mode keeps the rest.
  void FridgeController::trackCompressor() {
    const bool on = out_dehumidifier.get() != 0;
    if(compressor_was_on && !on) {
      compressor_off_since = uptimeSeconds();
    }
    compressor_was_on = on;
  }

  // A running compressor may go on running; a resting one starts only after
  // minimalDehumidifierOffTime. compressor_off_since starts at 0, so after a
  // boot the full rest runs from the boot: the controller cannot tell how long
  // the power was gone, and a reset from a supply dip (POWERON) under a running
  // compressor must not be followed by the same inrush at once.
  bool FridgeController::compressorMayRun() {
    return out_dehumidifier.get() != 0 ||
           uptimeSeconds() - compressor_off_since > settings.daynight.minimalDehumidifierOffTime;
  }

  void FridgeController::controlDehumidifier() {
    humidity_avg_short.push(state.humidity);
    humidity_avg_long.push(state.humidity);

    float temp_limit = state.target_temperature - 1;
    float humidity_avg = settings.daynight.useLongHumidityAvg > 0 ? humidity_avg_long.avg() : humidity_avg_short.avg();

    static uint8_t dehumidify = 0;
    static uint8_t temperature_override = 1;
    static uint32_t dehumidify_start_time = 0;

    if(state.temperature < temp_limit) {
      temperature_override = 0;
    }
    if(state.temperature > temp_limit + 1) {
      temperature_override = 1;
    }

    if(dehumidify) {
      if((humidity_avg < state.target_humidity) || (settings.daynight.maxDehumidifySeconds > 0 && (uptimeSeconds() - dehumidify_start_time) > settings.daynight.maxDehumidifySeconds)) {
        dehumidify = 0;
      }
    }
    else {
      if(state.humidity > (state.target_humidity + settings.daynight.targetHumidityDiff)) {
        dehumidify = 1;
        dehumidify_start_time = uptimeSeconds();
        humidity_avg_short.clear();
        humidity_avg_long.clear();
      }
    }

    state.out_dehumidifier = !isPaused() && dehumidify && temperature_override && compressorMayRun();

    if(state.out_dehumidifier) {
      out_dehumidifier.set(1);
      out_fan_backwall.set(fridge_on_fanspeed);
    }
    else {
      out_dehumidifier.set(0);
      out_fan_backwall.set(fridge_off_fanspeed);
    }
 }

  void FridgeController::controlCooling() {

    static uint8_t cool = 0;

    if(state.temperature > state.target_temperature + 0.8) {
      cool = 1;
    }
    if(state.temperature < state.target_temperature + 0.3) {
      cool = 0;
    }


    state.out_dehumidifier = !isPaused() && cool && compressorMayRun();

    out_dehumidifier.set(state.out_dehumidifier);
    out_fan_backwall.set(255);
  }

  void FridgeController::pulseHeater(float seconds) {
    // Nothing to do: do not switch on at all. Switching on and relying on the
    // off path would heat for as long as the loop task happens to be blocked.
    if(seconds <= 0.0f || heater_temp >= HEATER_MAX_TEMPERATURE) {
      esp_timer_stop(heater_off_timer);
      out_heater.set(0);
      if(seconds > 0.0f) {
        Serial.println("HEATER THROTTLING!");
      }
      return;
    }

    // Stop the previous pulse's timer before switching on, so it cannot fire
    // in between and cut this pulse short.
    esp_timer_stop(heater_off_timer);
    heater_turn_off = xTaskGetTickCount() + (TickType_t)(configTICK_RATE_HZ * seconds);
    out_heater.set(1);
    esp_timer_start_once(heater_off_timer, (uint64_t)(seconds * 1000000.0f));
  }

  void FridgeController::switchLoadsOff() {
    esp_timer_stop(heater_off_timer);
    heater_turn_off = xTaskGetTickCount();
    out_heater.set(0);
    out_dehumidifier.set(0);
    out_co2.set(0);
    out_light.set(0);
    // The status reports what the pins do. In test mode and direct control
    // compressor and light stay off until the next command, so they must not
    // be reported as commanded; under regulation the next pass sets them
    // again. state.out_heater stays: test mode and direct control pulse the
    // heater with it again on their next pass, the regulation recomputes it.
    state.out_dehumidifier = 0;
    state.out_light = 0;
    trackCompressor();
    // The fans stay as they are: they draw little, the internal one carries a
    // hot heater's warmth away, and the sensor failsafe never drives them again.
    // Only the back wall's takes the speed its mode gives a resting compressor,
    // as the next pass would: in dry, air over the cold evaporator puts the
    // condensate back into the air.
    const bool regulating = testmode_duration == 0 && !settings.mqttcontrol;
    if(regulating && (settings.workmode == FridgeControllerSettings::MODE_FULL ||
                      settings.workmode == FridgeControllerSettings::MODE_SMALL ||
                      settings.workmode == FridgeControllerSettings::MODE_DRY)) {
      out_fan_backwall.set(fridge_off_fanspeed);
    }
  }

  // The humidifier switches the way a plug's does: on once the air is drier
  // than the target by the band, off again when it is back at the target.
  void FridgeController::controlHumidifier() {
    if(isPaused()) {
      state.out_humidifier = 0;
    }
    else if(state.humidity < state.target_humidity - settings.daynight.targetHumidityDiff) {
      state.out_humidifier = 1;
    }
    else if(state.humidity >= state.target_humidity) {
      state.out_humidifier = 0;
    }
  }

  void FridgeController::controlHeater() {

    if (isPaused()) {
      state.out_heater = 0;
    }
    else if(state.is_day) {
      state.out_heater = heater_day_pid.tick(state.temperature, state.target_temperature);
    }
    else {
      state.out_heater = heater_night_pid.tick(state.temperature, state.target_temperature);
    }

    if(state.temperature > state.target_temperature + HEATER_OVERTEMP_MARGIN) {
      state.out_heater = 0;
    }

    pulseHeater(state.out_heater);

    heater_avg.push(heater_temp);
    auto fanramp = (heater_avg.avg() - HEATER_FANRAMP_START_TEMP) / (HEATER_FANRAMP_END_TEMP - HEATER_FANRAMP_START_TEMP);
    fanramp = fanramp < 0 ? 0 : fanramp > 1.0 ? 1.0 : fanramp;
    unsigned fanspeed = settings.fans.internal * 2.55 + fanramp * (255 - settings.fans.internal * 2.55);
    Serial.printf("HEATER FANSPEED: %u\n\r", fanspeed);
    out_fan_internal.set(fanspeed);
  }

  FridgeController::FridgeController(Fridgecloud& cloud) :
    cloud(cloud),
    out_heater(PIN_HEATER),
    out_dehumidifier(PIN_DEHUMIDIFIER),
    out_co2(PIN_CO2),
    out_light(PIN_LIGHT, 0),
    out_fan_internal(PIN_FAN_INTERNAL, 1, 0, 30000),
    out_fan_external(PIN_FAN_EXTERNAL, 2, 0, 30000),
    out_fan_backwall(PIN_FAN_BACKWALL, 3, 0, 30000),
    heater_day_pid(HEATER_PID_P, HEATER_PID_I, HEATER_PID_D),
    heater_night_pid(HEATER_PID_P, HEATER_PID_I, HEATER_PID_D),
    sht21(SHTSensor::SHTSensorType::SHT4X)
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

  void FridgeController::loadSettings(const String& settings_json) {
    FridgeControllerSettings new_settings;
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
      loadIfAvaliable(new_settings.daynight.day, doc["daynight"]["day"]);
      loadIfAvaliable(new_settings.daynight.night, doc["daynight"]["night"]);
      loadIfAvaliable(new_settings.daynight.maxDehumidifySeconds, doc["daynight"]["maxDehumidifySeconds"]);
      loadIfAvaliable(new_settings.daynight.targetHumidityDiff, doc["daynight"]["targetHumidityDiff"]);
      loadIfAvaliable(new_settings.daynight.useLongHumidityAvg, doc["daynight"]["useLongHumidityAvg"]);
      loadIfAvaliable(new_settings.daynight.linearChange, doc["daynight"]["linearChange"]);
      loadIfAvaliable(new_settings.daynight.minimalDehumidifierOffTime, doc["daynight"]["minimalDehumidifierOffTime"]);
      loadIfAvaliable(new_settings.co2.target, doc["co2"]["target"]);
      loadIfAvaliable(new_settings.co2.sunsetOff, doc["co2"]["sunsetOff"]);
      loadIfAvaliable(new_settings.co2.night, doc["co2"]["night"]);
      loadIfAvaliable(new_settings.day.temperature, doc["day"]["temperature"]);
      loadIfAvaliable(new_settings.day.humidity, doc["day"]["humidity"]);
      loadIfAvaliable(new_settings.night.temperature, doc["night"]["temperature"]);
      loadIfAvaliable(new_settings.night.humidity, doc["night"]["humidity"]);
      loadIfAvaliable(new_settings.lights.sunrise, doc["lights"]["sunrise"]);
      loadIfAvaliable(new_settings.lights.sunset, doc["lights"]["sunset"]);
      loadIfAvaliable(new_settings.lights.limit, doc["lights"]["limit"]);
      loadIfAvaliable(new_settings.lights.maintenanceOn, doc["lights"]["maintenanceOn"]);
      loadIfAvaliable(new_settings.fans.external, doc["fans"]["external"]);
      loadIfAvaliable(new_settings.fans.internal, doc["fans"]["internal"]);
    }

    Serial.printf("#################################################\n\r");
    Serial.printf("new_settings.workmode: %s\n\r", new_settings.workmode);
    Serial.printf("new_settings.daynight.day: %lu\n\r", new_settings.daynight.day);
    Serial.printf("new_settings.daynight.night: %lu\n\r", new_settings.daynight.night);
    Serial.printf("new_settings.daynight.maxDehumidifySeconds: %lu\n\r", new_settings.daynight.maxDehumidifySeconds);
    Serial.printf("new_settings.daynight.targetHumidityDiff: %f\n\r", new_settings.daynight.targetHumidityDiff);
    Serial.printf("new_settings.daynight.useLongHumidityAvg: %f\n\r", new_settings.daynight.useLongHumidityAvg);
    Serial.printf("new_settings.daynight.linearChange: %f\n\r", new_settings.daynight.linearChange);
    Serial.printf("new_settings.daynight.minimalDehumidifierOffTime: %lu\n\r", new_settings.daynight.minimalDehumidifierOffTime);
    Serial.printf("new_settings.co2.target: %.0f\n\r", new_settings.co2.target);
    Serial.printf("new_settings.co2.sunsetOff: %.0f\n\r", new_settings.co2.sunsetOff);
    Serial.printf("new_settings.co2.night: %.0f\n\r", new_settings.co2.night);
    Serial.printf("new_settings.day.temperature: %.2f\n\r", new_settings.day.temperature);
    Serial.printf("new_settings.day.humidity: %.0f\n\r", new_settings.day.humidity);
    Serial.printf("new_settings.night.temperature: %.2f\n\r", new_settings.night.temperature);
    Serial.printf("new_settings.night.humidity: %.0f\n\r", new_settings.night.humidity);
    Serial.printf("new_settings.lights.sunrise: %f\n\r", new_settings.lights.sunrise);
    Serial.printf("new_settings.lights.sunset: %f\n\r", new_settings.lights.sunset);
    Serial.printf("new_settings.lights.limit: %f\n\r", new_settings.lights.limit);
    Serial.printf("new_settings.lights.maintenanceOn: %f\n\r", new_settings.lights.maintenanceOn);
    Serial.printf("new_settings.fans.external: %f\n\r", new_settings.fans.external);
    Serial.printf("new_settings.fans.internal: %f\n\r", new_settings.fans.internal);
    Serial.printf("#################################################\n\r");

    settings = new_settings;
  }

  std::string FridgeController::serializeSettings() {
    DynamicJsonDocument doc(2048);

    doc["workmode"] = settings.workmode;
    doc["daynight"]["day"] = settings.daynight.day;
    doc["daynight"]["night"] = settings.daynight.night;
    doc["daynight"]["maxDehumidifySeconds"] = settings.daynight.maxDehumidifySeconds;
    doc["daynight"]["targetHumidityDiff"] = settings.daynight.targetHumidityDiff;
    doc["daynight"]["useLongHumidityAvg"] = settings.daynight.useLongHumidityAvg;
    doc["daynight"]["linearChange"] = settings.daynight.linearChange;
    doc["daynight"]["minimalDehumidifierOffTime"] = settings.daynight.minimalDehumidifierOffTime;
    doc["co2"]["target"] = settings.co2.target;
    doc["co2"]["sunsetOff"] = settings.co2.sunsetOff;
    doc["co2"]["night"] = settings.co2.night;
    doc["day"]["temperature"] = settings.day.temperature;
    doc["day"]["humidity"] = settings.day.humidity;
    doc["night"]["temperature"] = settings.night.temperature;
    doc["night"]["humidity"] = settings.night.humidity;
    doc["lights"]["sunrise"] = settings.lights.sunrise;
    doc["lights"]["sunset"] = settings.lights.sunset;
    doc["lights"]["limit"] = settings.lights.limit;
    doc["lights"]["maintenanceOn"] = settings.lights.maintenanceOn;
    doc["fans"]["external"] = settings.fans.external;
    doc["fans"]["internal"] = settings.fans.internal;


    std::stringstream stream;
    serializeJson(doc, stream);
    return stream.str();
  }

  // A setting saved unchanged writes nothing: an editor saves on a press,
  // and a button that presses itself must not wear the flash out or upload
  // the same document over and over.
  void FridgeController::saveAndUploadSettings() {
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

  void FridgeController::init() {
    char errorString[200];
    uint8_t errorcode;

    loadTimezone();

    pinMode(12, INPUT);
    pinMode(13, INPUT);
    pinMode(15, INPUT);
    pinMode(26, INPUT);

    pinMode(PIN_NTC1, INPUT);
    pinMode(PIN_NTC2, INPUT);
    pinMode(PIN_NTC3, INPUT);
    pinMode(PIN_NTC4, INPUT);

    auto saved_settings = fg::settings().getStr("config");
    loadSettings(saved_settings.c_str());
    saved_config = serializeSettings();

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
      if(command["action"] && command["action"] == std::string("test")) {
        testmode_duration = TESTMODE_MAX_DURATION;

        testmode_heater_power = command["outputs"]["heater"].as<float>();
        out_dehumidifier.set(command["outputs"]["dehumidifier"].as<uint8_t>());
        out_co2.set(command["outputs"]["co2"].as<uint8_t>());
        out_light.set(command["outputs"]["lights"].as<float>() * 2.55);
        out_fan_internal.set(command["outputs"]["fanint"].as<float>() * 2.55);
        out_fan_external.set(command["outputs"]["fanext"].as<float>() * 2.55);
        out_fan_backwall.set(command["outputs"]["fanbw"].as<float>() * 2.55);

        Serial.print("TEST HEATER:       ");
        Serial.println(command["outputs"]["heater"].as<uint8_t>());
        Serial.print("TEST DEHUMIDIFIER: ");
        Serial.println(command["outputs"]["dehumidifier"].as<uint8_t>());
        Serial.print("TEST CO2:          ");
        Serial.println(command["outputs"]["co2"].as<uint8_t>());
        Serial.print("TEST LIGHTS:       ");
        Serial.println(command["outputs"]["lights"].as<float>());
        Serial.print("TEST FANS INTERNAL:       ");
        Serial.println(command["outputs"]["fanint"].as<float>());
        Serial.print("TEST FANS EXTERNAL:       ");
        Serial.println(command["outputs"]["fanext"].as<float>());
        Serial.print("TEST FANS BACKWALL:       ");
        Serial.println(command["outputs"]["fanbw"].as<float>());
      }
      else if(command["action"] && command["action"] == std::string("stoptest")) {
        testmode_duration = 0;
      } else if(command["action"] && command["action"] == std::string("maintenance")) {
        float durationMinutes = command["durationMinutes"].as<float>();
        char buf[64];
        pause_start_tick = xTaskGetTickCount();
        pause_duration_ticks = (TickType_t)(configTICK_RATE_HZ * durationMinutes * 60);
        snprintf(buf, sizeof(buf), "message-maintenance-mode-activated-remote:%d", (int)roundf(durationMinutes));
        cloud.log(buf);
      }
      else if(grow::handleCommand(command)) {
        // The grow standing in the place, for the grow screens.
      }
      else if(wifiHandleAuxCommand(command, &cloud)) {
        // Shared socket_remove / socket_set / socket_test handling.
      }
    });

    // Boot-time hardware-info report of paired sockets + Terp Cam URL, so the
    // cloud can show and manage them (queued, safe without a connection).
    wifiAddCapability(grow::CAP);
    wifiInitAuxCloudReporting(&cloud);

    cloud.onUpdate([&](bool updating) {
      if(updating) {
        out_heater.set(0);
        out_dehumidifier.set(0);
        out_co2.set(0);
        out_light.set(0);

        // Reset the logical outputs too: smart sockets are commanded from
        // state.out_*, not the physical out_* pins. Without this the cached
        // socket state stays "on".
        state.out_heater = 0;
        state.out_dehumidifier = 0;
        state.out_humidifier = 0;
        state.out_co2 = 0;
        state.out_light = 0;

        // The OTA download blocks the loop task until reboot, so loop() and
        // wifiTick() will not run again to push the OFF command to the smart
        // sockets. Flush it synchronously here, otherwise a socket-controlled
        // output (e.g. the heater) stays on through the whole update.
        wifiForceAllSmartSocketsOff();
      }
    });

    cloud.onControl([&](std::pair<std::string, std::string> output) {
      if(settings.mqttcontrol) {
        if(output.first == std::string("heater")) {
          testmode_heater_power = atof(output.second.c_str());
          state.out_heater = testmode_heater_power;
        }
        if(output.first == std::string("dehumidifier")) {
          auto dehumidifier = atoi(output.second.c_str());
          state.out_dehumidifier = dehumidifier;
          out_dehumidifier.set(dehumidifier);
        }
        if(output.first == std::string("co2")) {
          auto co2 = atoi(output.second.c_str());
          if(co2 != 0) {
            co2_valve_close = xTaskGetTickCount() + co2;
            state.out_co2 = 1;
            out_co2.set(1);
          }
        }
        if(output.first == std::string("light")) {
          auto lights = atof(output.second.c_str());
          state.out_light = lights;
          out_light.set(lights * 255.0f);
        }
        if(output.first == std::string("fan-internal")) {
          auto fan = atof(output.second.c_str()) * 255.0f;
          directmode_fan_internal = fan;
        }
        if(output.first == std::string("fan-external")) {
          auto fan = atof(output.second.c_str()) * 255.0f;
          out_fan_external.set(fan);
        }
        if(output.first == std::string("fan-backwall")) {
          auto fan = atof(output.second.c_str()) * 255.0f;
          out_fan_backwall.set(fan);
        }
      }
    });

    esp_timer_create_args_t heater_off_args = {};
    heater_off_args.callback = [](void* output) { static_cast<PinOutput*>(output)->set(0); };
    heater_off_args.arg = &out_heater;
    heater_off_args.name = "heater_off";
    esp_timer_create(&heater_off_args, &heater_off_timer);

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

    Wire1.begin(PIN_SENSOR_I2CSDA, PIN_SENSOR_I2CSCL, SENSOR_I2C_FRQ);

    if (sht21.init(Wire1)) {
      Serial.print("init(): success\n");
    } else {
      if (sht21.init(Wire)) {
        Serial.print("LEGACY INIT\n");
      } else {
        Serial.print("init(): failed\n");
      }
    }
    sht21.setAccuracy(SHTSensor::SHT_ACCURACY_MEDIUM); // only supported by SHT3x

    scd4x.begin(Wire);

    unsigned  error = scd4x.stopPeriodicMeasurement();
    if (error) {
        Serial.print("Error trying to execute stopPeriodicMeasurement(): ");
        // errorToString(error, errorMessage, 256);
        // Serial.println(errorMessage);
    }

    error = scd4x.setAutomaticSelfCalibration(0);
    if (error) {
        Serial.print("Error trying to execute setAutomaticSelfCalibration(): ");
        // errorToString(error, errorMessage, 256);
        // Serial.println(errorMessage);
    }

    // Start Measurement
    error = scd4x.startPeriodicMeasurement();
    if (error) {
        Serial.print("Error trying to execute startPeriodicMeasurement(): ");
        // errorToString(error, errorMessage, 256);
        // Serial.println(errorMessage);
    }

    Serial.println("Waiting for first measurement... (5 sec)");

    co2_inject_end = xTaskGetTickCount() + CO2_INJECT_DELAY;
  }

  void FridgeController::fastloop() {
    if(tickPassed(heater_turn_off)) {
      out_heater.set(0);
    }
    if(testmode_duration == 0 && out_co2.get()) {
      state.out_co2 += xTaskGetTickCount() - co2_inject_start;
      co2_inject_start = xTaskGetTickCount();

      if(tickPassed(co2_valve_close)) {
        out_co2.set(0);
      }
    }
  }

  void FridgeController::loop() {
    grow::loop(cloud);
    trackCompressor();
    updateSensors();
    checkDayCycle();

    if(testmode_duration > 0) {
      testmode_duration--;
      Serial.println("TESTMODE ACTIVE!");
      pulseHeater(testmode_heater_power / 100.0f);
    }
    else if(settings.mqttcontrol) {
      Serial.println("Direct control mode active");;
      pulseHeater(testmode_heater_power);

      if(tickPassed(directmode_timer)) {
        Serial.println("DIRECTMODE TIMEOUT! REVERTING!");
        auto saved_settings = fg::settings().getStr("config");
        loadSettings(saved_settings.c_str());
      }
      heater_avg.push(heater_temp);
      auto fanramp = (heater_avg.avg() - HEATER_FANRAMP_START_TEMP) / (HEATER_FANRAMP_END_TEMP - HEATER_FANRAMP_START_TEMP);
      fanramp = fanramp < 0 ? 0 : fanramp > 1.0 ? 1.0 : fanramp;
      unsigned fanspeed = directmode_fan_internal + fanramp * (255 - directmode_fan_internal);
      Serial.printf("HEATER FANSPEED: %u\n\r", fanspeed);
      out_fan_internal.set(fanspeed);
    }
    else if(sensors_valid == false) {
      Serial.println("SENSOR ERROR!!! FAILSAVE MODE!!!");

      out_heater.set(0);
      state.out_heater = 0;
      out_dehumidifier.set(0);
      state.out_dehumidifier = 0;
      state.out_humidifier = 0;
      out_co2.set(0);
      out_light.set(0);
      state.out_light = 0;
      // A socket keeps the last target it was given, resent every minute, so
      // without this a heater socket that was on when the sensor failed would
      // go on heating with nothing measuring the air.
      wifiReportSmartSocketOutputs(SmartSocketOutputStates());
    }
    else {
      if(settings.workmode == FridgeControllerSettings::MODE_FULL) {
        Serial.println("MODE FULL");
        fridge_off_fanspeed = 0;
        fridge_on_fanspeed = 255;
        controlCo2();
        controlLight();
        controlDehumidifier();
        controlHeater();
        state.out_humidifier = 0;
        out_fan_external.set(settings.fans.external * 2.55);
      }
      else if(settings.workmode == FridgeControllerSettings::MODE_SMALL) {
        Serial.println("MODE SMALL");
        fridge_off_fanspeed = 128;
        fridge_on_fanspeed = 255;
        controlCo2();
        controlLight();
        controlDehumidifier();
        controlHeater();
        state.out_humidifier = 0;
        out_fan_external.set(settings.fans.external * 2.55);
      }
      // else if(settings.workmode == FridgeControllerSettings::MODE_EXP) {
      //   Serial.println("MODE EXPERIMENTAL");
      //   controlCo2();
      //   controlLight();
      //   controlDehumidifierExperimental();
      //   controlHeater();
      // }
      else if(settings.workmode == FridgeControllerSettings::MODE_TEMP) {
        Serial.println("MODE TEMP");
        controlLight();
        controlCooling();
        controlHumidifier();
        controlHeater();
        controlCo2();
        out_fan_external.set(settings.fans.external * 2.55);
      }
      else if(settings.workmode == FridgeControllerSettings::MODE_DRY) {
        Serial.println("MODE DRY");
        // Airflow over the cold evaporator during compressor rests blows the
        // condensate back into the air, so the back-wall fan stays off then.
        fridge_off_fanspeed = 0;
        fridge_on_fanspeed = 255;
        controlDehumidifier();
        controlHeater();
        state.out_humidifier = 0;
        out_co2.set(0);
        out_light.set(0);
        state.out_light = 0;
        out_fan_external.set(settings.fans.external * 2.55);
      }
      else if(settings.workmode == FridgeControllerSettings::MODE_BREED) {
        Serial.println("MODE BREED");
        controlHeater();
        controlCooling();
        controlHumidifier();
        out_co2.set(0);
        out_light.set(0);
        state.out_light = 0;
        out_fan_external.set(settings.fans.external * 2.55);
      }
      else {
        Serial.println("MODE OFF");
        out_heater.set(0);
        state.out_heater = 0;
        out_dehumidifier.set(0);
        state.out_dehumidifier = 0;
        state.out_humidifier = 0;
        out_co2.set(0);
        out_light.set(0);
        state.out_light = 0;

        out_fan_internal.set(0);
        out_fan_external.set(0);
        out_fan_backwall.set(0);
      }

      if (settings.lights.maintenanceOn > 0 && isPaused()) {
          state.out_light = 15.0f;
          out_light.set(255.0f * (state.out_light / 100.0f));
      }

      // An override from the cloud holds the light for as long as it lasts, at
      // the brightness the grower allows. The light sockets follow the output,
      // so they are held with it.
      bool light_forced_on = false;
      const bool light_overridden = wifiLightOutputOverride(light_forced_on);
      if(light_overridden) {
        state.out_light = light_forced_on ? settings.lights.limit : 0;
        out_light.set(255.0f * (state.out_light / 100.0f));
      }

      const bool controlling = settings.workmode != FridgeControllerSettings::MODE_OFF && !isPaused();

      SmartSocketOutputStates socket_states;
      socket_states.dehumidifier_on = state.out_dehumidifier > 0;
      socket_states.heater_on = state.out_heater > 0;
      socket_states.light_on = state.out_light > 0;
      // A second light, typically under the canopy, joins the main light in
      // the middle of its sunrise and leaves in the middle of its sunset, and
      // stays dark during maintenance so it does not dazzle whoever works on
      // the plants.
      socket_states.secondary_light_on = light_overridden
          ? light_forced_on
          : state.out_light > 0 && !isPaused() && state.sunrise_factor >= 0.5f && state.sunset_factor >= 0.5f;
      socket_states.co2_on = state.out_co2 > 0;
      socket_states.humidifier_on = state.out_humidifier > 0;
      socket_states.running = controlling;
      // The same cut controlHeater applies to the heater, for the heater
      // sockets that something other than the heater output could hold on.
      socket_states.heater_too_warm = state.temperature > state.target_temperature + HEATER_OVERTEMP_MARGIN;
      wifiReportSmartSocketOutputs(socket_states);

      if(state.co2 < CO2_LEVEL_CRITICAL) {
        if(++co2_low_count >= 60) {
          if(!co2_warning_triggered) {
            cloud.log("message-co2-low");
            co2_warning_triggered = true;
          }
        }
      }
      else {
        co2_low_count = 0;
        co2_warning_triggered = false;
      }
    }



    trackCompressor();

    Serial.printf("%s T:%.2f°C H:%.0f%% CO2:%.0fppm H:%.2f D:%.0f L:%.0f C:%.0f\n\r",
      state.is_day ? "DAY" : "NIGHT", state.temperature, state.humidity, state.co2,
      state.out_heater, state.out_dehumidifier, state.out_light, state.out_co2);

    // Stack-allocated so this hot per-tick document never hits the heap
    // allocator. Capacity is sized for the keys populated below — bump it
    // (and the JSON_OBJECT_SIZE() terms) whenever a new field is added.
    StaticJsonDocument<
        JSON_OBJECT_SIZE(2)   // top: sensors, outputs
      + JSON_OBJECT_SIZE(3)   // sensors: temperature, humidity, co2
      + JSON_OBJECT_SIZE(7)   // outputs: co2, dehumidifier, heater, light, fan-internal, fan-external, fan-backwall
      + 32                    // small headroom
    > status;

    status["sensors"]["temperature"] = state.temperature;
    status["sensors"]["humidity"] = state.humidity;
    status["sensors"]["co2"] = state.co2;

    status["outputs"]["co2"] = state.out_co2;
    status["outputs"]["dehumidifier"] = state.out_dehumidifier;
    status["outputs"]["heater"] = state.out_heater;
    status["outputs"]["light"] = state.out_light;

//    if(cloud.directMode()) {
      status["outputs"]["fan-internal"] = out_fan_internal.get() / 255.0f;
      status["outputs"]["fan-external"] = out_fan_external.get() / 255.0f;
      status["outputs"]["fan-backwall"] = out_fan_backwall.get() / 255.0f;
//    }

    if (cloud.updateStatus(status)) {
      state.out_co2 = 0;
    }


    if (sntp_get_sync_status()) {
      printf("got time from sntp server\n");
      time_t now;
      struct tm timeinfo;
      time(&now);
      MCP7940.adjust(now);
    }
  }

  std::array<const char*, 6> modes = {
    FridgeControllerSettings::MODE_OFF,
    FridgeControllerSettings::MODE_BREED,
    FridgeControllerSettings::MODE_TEMP,
    FridgeControllerSettings::MODE_SMALL,
    FridgeControllerSettings::MODE_FULL,
    FridgeControllerSettings::MODE_DRY,
  };

  static const std::array<Text, 6> MODE_NAMES = {
    Text::MODE_OFF, Text::GERMINATION, Text::GREENHOUSE, Text::SMALL_PLANT, Text::BIG_PLANT, Text::DRYING,
  };

  bool FridgeController::modeUsesLight() const {
    return settings.workmode == FridgeControllerSettings::MODE_TEMP || settings.workmode == FridgeControllerSettings::MODE_FULL || settings.workmode == FridgeControllerSettings::MODE_SMALL;
  }

  // Day and night targets of their own: every mode with a light, and drying.
  bool FridgeController::modeHasDayNight() const {
    return modeUsesLight() || settings.workmode == FridgeControllerSettings::MODE_DRY;
  }

  bool FridgeController::modeUsesHumidity() const {
    return settings.workmode == FridgeControllerSettings::MODE_FULL || settings.workmode == FridgeControllerSettings::MODE_SMALL || settings.workmode == FridgeControllerSettings::MODE_DRY;
  }

  // day and night are structs of two types, so ?: cannot pick between them.
  float& FridgeController::targetTemperature(bool day) {
    return day ? settings.day.temperature : settings.night.temperature;
  }

  float& FridgeController::targetHumidity(bool day) {
    return day ? settings.day.humidity : settings.night.humidity;
  }

  uint32_t FridgeController::maintenanceSecondsLeft() const {
    if(pause_duration_ticks == 0) return 0;
    const TickType_t elapsed = xTaskGetTickCount() - pause_start_tick;
    if(elapsed >= pause_duration_ticks) return 0;
    return (pause_duration_ticks - elapsed + configTICK_RATE_HZ - 1) / configTICK_RATE_HZ;
  }

  unsigned int FridgeController::maintenanceMinutesLeft() const {
    return (maintenanceSecondsLeft() + 59) / 60;
  }

  // Started and ended alike: the cloud reads 0 minutes as the end.
  void FridgeController::setMaintenance(unsigned int minutes) {
    char buf[64];
    pause_start_tick = xTaskGetTickCount();
    pause_duration_ticks = (TickType_t)(configTICK_RATE_HZ * minutes * 60);
    snprintf(buf, sizeof(buf), "message-maintenance-mode-activated:%u", minutes);
    cloud.log(buf);
  }

  void FridgeController::showMaintenance(UserInterface* ui) {
    ui->push<MaintenanceSheet>(ui, [this]() { return maintenanceMinutesLeft(); }, [this](unsigned int minutes) { setMaintenance(minutes); });
  }

  void FridgeController::initSettingsMenu(UserInterface* ui) {
    buildSettingsMenu(ui);
  }

  SelectMenu* FridgeController::buildSettingsMenu(UserInterface* ui) {
    auto menu = ui->push<SelectMenu>(tr(Text::MENU));
    menu->addBack(ui);

    // Only once the cloud has pushed a grow: without one the menu is the one
    // every server and a device without the cloud get.
    if(grow::available()) {
      menu->addOption(tr(Text::GROW), ICON8_LEAF, [ui]() {
        showGrowMenu(ui);
      }, [](char* buf, size_t size) { growRowValue(buf, size); });
    }

    menu->addOption(tr(Text::MAINTENANCE_MODE), ICON8_WRENCH, [ui, this, menu]() {
      // Back on "zurück" once the sheet closes: presses alone would start the
      // next window whenever one ends.
      menu->select(0);
      showMaintenance(ui);
    }, [this](char* buf, size_t size) {
      const unsigned int left = maintenanceMinutesLeft();
      if(left) formatWithUnit(buf, size, left, 0, "min");
      else snprintf(buf, size, "%s", tr(Text::OFF));
    });

    menu->addOption(tr(Text::CLIMATE_AND_LIGHT), ICON8_THERMO, [ui, this]() {
      showClimateMenu(ui);
    });

    menu->addOption(tr(Text::SOCKETS_AND_CAMERA), ICON8_PLUG, [ui, this]() {
      auto devices = ui->push<SelectMenu>(tr(Text::SOCKETS_AND_CAMERA));
      devices->addBack(ui);
      devices->addOption(tr(Text::SMART_SOCKETS), [ui, this]() { showSmartSocketsUi(ui, &cloud); });
      devices->addOption("Terp Cam", [ui, this]() { showTerpCamUi(ui, &cloud); });
    });

    menu->addOption(tr(Text::SYSTEM), ICON8_GEAR, [ui, this]() {
      showSystemMenu(ui);
    });
    // On "zurück", wherever it is built (from Home, after a language change):
    // presses alone go back, they never reach a row's action.
    menu->select(0);
    return menu;
  }

  void FridgeController::showClimateMenu(UserInterface* ui, unsigned int select) {
    auto menu = ui->push<SelectMenu>(tr(Text::CLIMATE_AND_LIGHT));
    menu->addBack(ui);
    const String& mode = settings.workmode;

    // "Modus" rather than "Betriebsart" here: the short label leaves room for the mode beside it.
    menu->addOption(tr(Text::MODE), [ui, this]() {
      uint32_t current = 0;
      bool known = false;
      std::vector<std::string> names;
      for(size_t i = 0; i < modes.size(); i++) {
        if(settings.workmode == modes[i]) {
          current = i;
          known = true;
        }
        names.push_back(tr(MODE_NAMES[i]));
      }
      ui->push<SelectInput>(tr(Text::CONTROL_MODE), current, names, [ui, this, current, known](uint32_t selected) {
        // A mode this firmware does not know opens on the first one, "aus":
        // pressed through, it would switch the fridge off.
        if(!known && selected == current) {
          ui->pop();
          return;
        }
        settings.workmode = modes[selected];
        saveAndUploadSettings();
        // Which settings there are depends on the mode: the list is built anew.
        ui->pop();
        ui->pop();
        showClimateMenu(ui, 1);
      });
    }, [this](char* buf, size_t size) {
      for(size_t i = 0; i < modes.size(); i++) {
        if(settings.workmode == modes[i]) snprintf(buf, size, "%s", tr(MODE_NAMES[i]));
      }
    });

    if(mode == FridgeControllerSettings::MODE_BREED || mode == FridgeControllerSettings::MODE_DRY) {
      menu->addOption(tr(Text::TEMPERATURE), [ui, this]() {
        ui->push<FloatInput>(tr(Text::TEMPERATURE), settings.night.temperature, "C", 0, 40, 1, 0, [ui, this](float value) {
          settings.night.temperature = value;
          saveAndUploadSettings();
          ui->pop();
        });
      }, [this](char* buf, size_t size) { formatWithUnit(buf, size, settings.night.temperature, 0, "C"); });
    }

    if(modeHasDayNight()) {
      for(const bool day : {true, false}) {
        menu->addOption(tr(day ? Text::DAY : Text::NIGHT), [ui, this, day]() {
          editDayNight(ui, day);
        }, [this, day](char* buf, size_t size) { formatDayNight(day, buf, size); });
      }
    }

    if(modeUsesLight()) {
      menu->addOption("CO2", [ui, this]() {
        ui->push<FloatInput>("CO2", settings.co2.target, "PPM", 100, 2000, 50, 0, [ui, this](float value) {
          settings.co2.target = value;
          saveAndUploadSettings();
          ui->pop();
        });
      }, [this](char* buf, size_t size) { formatWithUnit(buf, size, settings.co2.target, 0, "PPM"); });

      menu->addOption(tr(Text::LIGHT), [ui, this]() {
        editLightTimes(ui);
      }, [this](char* buf, size_t size) { formatLightTimes(buf, size); });

      menu->addOption(tr(Text::SUNRISE), [ui, this]() {
        ui->push<FloatInput>(tr(Text::SUNRISE), settings.lights.sunrise, "min", 0, 60, 1, 0, [ui, this](float value) {
          settings.lights.sunrise = value;
          saveAndUploadSettings();
          ui->pop();
        });
      }, [this](char* buf, size_t size) { formatWithUnit(buf, size, settings.lights.sunrise, 0, "min"); });
      menu->addOption(tr(Text::SUNSET), [ui, this]() {
        ui->push<FloatInput>(tr(Text::SUNSET), settings.lights.sunset, "min", 0, 60, 1, 0, [ui, this](float value) {
          settings.lights.sunset = value;
          saveAndUploadSettings();
          ui->pop();
        });
      }, [this](char* buf, size_t size) { formatWithUnit(buf, size, settings.lights.sunset, 0, "min"); });
      menu->addOption(tr(Text::MAX_LIGHT), [ui, this]() {
        ui->push<FloatInput>(tr(Text::MAX_LIGHT), settings.lights.limit, "%", 0, 100, 5, 0, [ui, this](float value) {
          settings.lights.limit = value;
          saveAndUploadSettings();
          ui->pop();
        });
      }, [this](char* buf, size_t size) { formatWithUnit(buf, size, settings.lights.limit, 0, "%"); });
    }

    if(mode != FridgeControllerSettings::MODE_OFF) {
      menu->addOption(tr(Text::EXTERNAL_FAN), [ui, this]() {
        ui->push<FloatInput>(tr(Text::EXTERNAL_FAN), settings.fans.external, "%", 0, 100, 1, 0, [ui, this](float value) {
          settings.fans.external = value;
          saveAndUploadSettings();
          ui->pop();
        });
      }, [this](char* buf, size_t size) { formatWithUnit(buf, size, settings.fans.external, 0, "%"); });
      menu->addOption(tr(Text::INTERNAL_FAN), [ui, this]() {
        ui->push<FloatInput>(tr(Text::INTERNAL_FAN_MIN), settings.fans.internal, "%", 10, 100, 1, 0, [ui, this](float value) {
          settings.fans.internal = value;
          saveAndUploadSettings();
          ui->pop();
        });
      // The editor's title says it is a minimum; the row has no room for "min.".
      }, [this](char* buf, size_t size) { formatWithUnit(buf, size, settings.fans.internal, 0, "%"); });
    }

    menu->select(select);
  }

  // "24 °C · 70 %", as far as the mode regulates them.
  void FridgeController::formatDayNight(bool day, char* buf, size_t size) {
    char part[16];
    buf[0] = 0;
    if(modeUsesLight()) {
      formatWithUnit(buf, size, targetTemperature(day), 0, "C");
    }
    if(modeUsesHumidity()) {
      formatWithUnit(part, sizeof(part), targetHumidity(day), 0, "%");
      const size_t length = strlen(buf);
      snprintf(buf + length, size - length, "%s%s", length ? " " L_dot " " : "", part);
    }
  }

  // How many whole seconds of a day the comparisons in loop() call day; the
  // same reading as daySecondsOf in shared-types (v1/day-night.ts).
  static uint32_t litSecondsOf(uint32_t day, uint32_t night) {
    const uint32_t DAY = 24 * 60 * 60;
    if(day == night) return 0;
    if(day < night) {
      const uint32_t end = night - 1 < DAY - 1 ? night - 1 : DAY - 1;
      return end > day ? end - day : 0;
    }
    return (day < DAY - 1 ? DAY - 1 - day : 0) + (night < DAY ? night : DAY);
  }

  // "06–24 Uhr"; with minutes the times alone, as the suffix would not fit
  // beside the label. Light out at midnight reads as the end of the day. A
  // light that never goes out - the cloud writes both times past a day for
  // it - or never comes on reads as "24 h" or "0 h" (Chris, 2026-12-17).
  void FridgeController::formatLightTimes(char* buf, size_t size) {
    const uint32_t lit = litSecondsOf(settings.daynight.day, settings.daynight.night);
    if(lit >= 24 * 60 * 60 - 2 || lit == 0) {
      snprintf(buf, size, "%s h", lit ? "24" : "0");
      return;
    }
    const uint32_t on = utcToLocal(settings.daynight.day);
    // The cloud writes a light out at midnight UTC as 23:59:59 (lightWindowTimes).
    uint32_t off = utcToLocal(settings.daynight.night == 86399 ? 0 : settings.daynight.night);
    if(off == 0) off = 86400;
    if(on % 3600 == 0 && off % 3600 == 0) {
      snprintf(buf, size, "%02u" L_dash "%02u%s", (unsigned)(on / 3600), (unsigned)(off / 3600),
               tr(timezoneIsSet() ? Text::CLOCK_SUFFIX : Text::UTC_SUFFIX));
    }
    else {
      snprintf(buf, size, "%02u:%02u" L_dash "%02u:%02u", (unsigned)(on / 3600), (unsigned)(on % 3600 / 60),
               (unsigned)(off / 3600), (unsigned)(off % 3600 / 60));
    }
  }

  // Day or night in one go: the temperature, then the humidity, as far as the
  // mode regulates them. Each is saved as it is pressed.
  void FridgeController::editDayNight(UserInterface* ui, bool day) {
    auto humidity = [ui, this, day]() {
      ui->push<FloatInput>(tr(day ? Text::DAY_HUMIDITY : Text::NIGHT_HUMIDITY), targetHumidity(day), "%", 0, 100, 1, 0, [ui, this, day](float value) {
        targetHumidity(day) = value;
        saveAndUploadSettings();
        ui->pop();
      });
    };

    if(modeUsesLight()) {
      ui->push<FloatInput>(tr(day ? Text::DAY_TEMPERATURE : Text::NIGHT_TEMPERATURE), targetTemperature(day), "C", 0, 40, 1, 0, [ui, this, day, humidity](float value) {
        targetTemperature(day) = value;
        saveAndUploadSettings();
        ui->pop();
        if(modeUsesHumidity()) humidity();
      });
    }
    else if(modeUsesHumidity()) {
      humidity();
    }
  }

  // Light on, then light off, on the display's wall clock; kept in UTC.
  // Both times first, then one save: a long press on the second cancels
  // the first too. Unchanged, nothing is written - the cloud writes some
  // windows in forms the editor cannot show (lightWindowTimes in
  // shared-types): a light that never goes out as both times past a day, one
  // out at midnight UTC as 23:59:59. Saved back as shown, the one would turn
  // into a light that never comes on, the other go out a minute early.
  void FridgeController::editLightTimes(UserInterface* ui) {
    const uint32_t DAY = 24 * 60 * 60;
    const uint32_t day = settings.daynight.day, night = settings.daynight.night;
    uint32_t on, off;
    if(day >= DAY && night >= DAY) {
      on = night % DAY;
      off = on;
    }
    else {
      on = day % DAY;
      off = night == DAY - 1 ? 0 : night % DAY;
    }
    const uint32_t shown_on = utcToLocal(on) / 60, shown_off = utcToLocal(off) / 60;
    ui->push<TimeEntry>(timeLabel(Text::DAYRISE_UTC, Text::DAYRISE), utcToLocal(on), [ui, this, off, shown_on, shown_off](uint32_t first) {
      ui->pop();
      ui->push<TimeEntry>(timeLabel(Text::NIGHTFALL_UTC, Text::NIGHTFALL), utcToLocal(off), [ui, this, first, shown_on, shown_off](uint32_t second) {
        ui->pop();
        if(first / 60 == shown_on && second / 60 == shown_off) {
          return;
        }
        settings.daynight.day = localToUtc(first);
        // Out at midnight UTC is 23:59:59, as the cloud writes it: at 0 the
        // evening ramp would run all day (lightWindowTimes in shared-types).
        const uint32_t night = localToUtc(second);
        settings.daynight.night = night == 0 && settings.daynight.day != 0 ? DAY - 1 : night;
        saveAndUploadSettings();
      });
    });
  }

  void FridgeController::showSystemMenu(UserInterface* ui, unsigned int select) {
    auto menu = ui->push<SelectMenu>(tr(Text::SYSTEM));
    menu->addBack(ui);

    menu->addOption(tr(Text::WIFI), [ui, this]() {
      showWifiUi(ui, &cloud, false);
    }, [](char* buf, size_t size) {
      snprintf(buf, size, "%s", tr(!wifiIsConfigured() ? Text::OFF : wifiIsConnected() ? Text::CONNECTED : Text::OFFLINE));
    });

    menu->addOption(timeLabel(Text::SYSTEM_TIME_UTC, Text::SYSTEM_TIME), [ui, this]() {
      const uint32_t shown = utcToLocal(state.timeofday) / 60;
      ui->push<TimeEntry>(timeLabel(Text::SYSTEM_TIME_UTC, Text::SYSTEM_TIME), utcToLocal(state.timeofday), [ui, this, shown](uint32_t value) {
        // Unchanged, the clock keeps its seconds: set again and again by
        // presses alone it would stand still at the minute.
        if(value / 60 == shown) {
          ui->pop();
          return;
        }
        // The date stays as it is; only the time of day changes. A clock from
        // before 2000 is no date to keep, and the RTC counts from 2000.
        time_t now = time(nullptr);
        if(now < 946684800) now = 946684800;
        // The new time nearest to the clock's, so a clock a minute slow at
        // midnight is not set back a whole day.
        time_t changed = now - now % 86400 + localToUtc(value);
        if(changed - now > 43200) changed -= 86400;
        else if(now - changed > 43200) changed += 86400;
        struct timeval time_now = {changed, 0};
        settimeofday(&time_now, NULL);
        MCP7940.adjust(DateTime((uint32_t)changed));
        state.timeofday = localToUtc(value);
        ui->pop();
      });
    }, [this](char* buf, size_t size) { formatTimeOfDay(buf, size, utcToLocal(state.timeofday)); });

    // Only for a device run without WiFi: a connected one has the cloud keep its
    // times on the wall clock, summer time included (docs/adr/0005).
    if(!wifiIsConfigured()) menu->addOption(tr(Text::TIMEZONE), [ui, this]() {
      // WiFi set up from this menu since: the row no longer applies.
      if(wifiIsConfigured()) {
        ui->pop();
        showSystemMenu(ui);
        return;
      }
      // The labels of every time change with it ("Uhrzeit (UTC)" becomes "Uhrzeit").
      showTimezoneEditor(ui, [ui, this]() {
        ui->pop();
        showSystemMenu(ui, 3);
      });
    }, [](char* buf, size_t size) { formatTimezone(timezoneOffsetMinutes(), buf, size); });

    menu->addOption(tr(Text::LANGUAGE), [ui, this]() {
      // Menus copy their labels: the ones underneath are built anew.
      showLanguageEditor(ui, [ui, this]() {
        ui->pop();
        ui->pop();
        initSettingsMenu(ui);
        showSystemMenu(ui, wifiIsConfigured() ? 3 : 4);
      });
    }, [](char* buf, size_t size) { snprintf(buf, size, "%s", languageName()); });

    menu->addOption(tr(Text::REBOOT), [ui]() {
      ui->push<TextDisplay>(tr(Text::REBOOTING), 1, []() {
        ESP.restart();
      }, 1500);
    });

    menu->addOption(tr(Text::CONN_LOSS_REBOOT), [ui]() {
      showRebootWatchdogUi(ui);
    });

    menu->select(select);
  }

  void FridgeController::initStatusMenu(UserInterface* ui) {
    ui->push<Dashboard>(this, ui);
  }

}
