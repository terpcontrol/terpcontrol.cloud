#pragma once

#include "fridgecloud.h"
#include <SensirionI2CScd4x.h>
#include "SHTSensor.h"
#include "output.h"
#include "automation.h"

#include "fghmi.h"
#include "pid.h"
#include "wifi.h"
#include "esp_timer.h"


namespace fg {

  struct FridgeControllerSettings {

    static constexpr const char* MODE_FULL = "full";
    static constexpr const char* MODE_SMALL = "small";
    static constexpr const char* MODE_TEMP = "temp";
    static constexpr const char* MODE_DRY = "dry";
    static constexpr const char* MODE_BREED = "breed";
    static constexpr const char* MODE_OFF = "off";
    static constexpr const char* MODE_EXP = "exp";

    bool mqttcontrol = false;

    struct {
      uint32_t day = 21600;
      uint32_t night = 79200;
      float maxDehumidifySeconds = 0;
      float targetHumidityDiff = 5.0;
      float useLongHumidityAvg = 1.0;
      float linearChange = 0;
      uint32_t minimalDehumidifierOffTime = 240;
    } daynight;

    struct {
      float target = 300;
      float sunsetOff = 0;
      float night = 0;
    } co2;

    struct {
      float temperature = 25.0;
      float humidity = 60.0;
    } day;

    struct {
      float temperature = 25.0;
      float humidity = 60.0;
    } night;

    String workmode = MODE_OFF;

    struct {
      float sunrise = 15.0;
      float sunset = 15.0;
      float limit = 100.0;
      float maintenanceOn = 0;
    } lights;

    struct {
      float external = 100.0;
      float internal = 100.0;
    } fans;

    void print() const;

  };


  class FridgeController : public AutomationController {
    static constexpr uint8_t PIN_HEATER = 33;
    static constexpr uint8_t PIN_DEHUMIDIFIER = 19;
    static constexpr uint8_t PIN_CO2 = 18;
    static constexpr uint8_t PIN_LIGHT = 21;

    static constexpr uint8_t PIN_NTC1 = 36;
    static constexpr uint8_t PIN_NTC2 = 39;
    static constexpr uint8_t PIN_NTC3 = 34;
    static constexpr uint8_t PIN_NTC4 = 35;

    static constexpr uint8_t PIN_SDA = 23;
    static constexpr uint8_t PIN_SCL = 22;

    static constexpr uint8_t PIN_FAN_INTERNAL = 4;
    static constexpr uint8_t PIN_FAN_EXTERNAL = 5;
    static constexpr uint8_t PIN_FAN_BACKWALL = 2;

    static constexpr uint8_t PIN_SENSOR_I2CSCL = 26;
    static constexpr uint8_t PIN_SENSOR_I2CSDA = 15;
    static constexpr uint32_t SENSOR_I2C_FRQ = 10000;


    static constexpr float LIGHT_TEMP_HYST = 1.0f;
    static constexpr float LIGHT_TEMP_OFF_OFFSET = 5.0f;
    static constexpr float LIGHT_MIN_DIM = 0.15f;
    static constexpr float LIGHT_CONTROL_SPEED = 0.01f;

    static constexpr int CO2_SAMPLE_DELAY = 100;
    static constexpr int WARN_LEVEL_CO2_MIN = 100;

    static constexpr double HEATER_MAX_TEMPERATURE = 80.0;
    // Hard stop for the regulated heater: however the PID ends up, it never
    // heats a box that is already this far above its target.
    static constexpr float HEATER_OVERTEMP_MARGIN = 5.0f;
    static constexpr double HEATER_PID_P = 0.5;
    static constexpr double HEATER_PID_I = 0.001;
    static constexpr double HEATER_PID_D = 100.0;
    static constexpr double HEATER_FANRAMP_START_TEMP = 30.0;
    static constexpr double HEATER_FANRAMP_END_TEMP = 60.0;

    static constexpr TickType_t CO2_INJECT_PERIOD = configTICK_RATE_HZ * 120.0;
    static constexpr TickType_t CO2_INJECT_DURATION = configTICK_RATE_HZ * 0.2;
    static constexpr TickType_t CO2_INJECT_MAX_DURATION = configTICK_RATE_HZ * 10;
    static constexpr TickType_t CO2_INJECT_DELAY = configTICK_RATE_HZ * 120.0;
    // A CO2 smart socket cannot follow pulses this short: it is on for the
    // valve's pulse rounded up to the next 5 s.
    static constexpr TickType_t CO2_SOCKET_STEP = configTICK_RATE_HZ * 5;
    static constexpr uint32_t CO2_INJECT_MAX_COUNT = CO2_INJECT_MAX_DURATION / CO2_INJECT_DURATION;
    static constexpr float CO2_LEVEL_CRITICAL = 200.0;
    static constexpr float CO2_OVERSWING_ABORT = 300.0;

    static constexpr float MAX_SENSOR_DEVIATION = 15.0;
    static constexpr float SENSOR_DEVIATION_OVER = 12.0;
    // How far the water vapour the two sensors find may differ, as a share of
    // the SHT's, for the SCD4x to be the same air read too warm. Within 20 % on
    // the fridges where it happens; a temperature MAX_SENSOR_DEVIATION too high
    // beside a right humidity makes it more than twice as much.
    static constexpr float SAME_AIR_TOLERANCE = 0.3;
    static constexpr unsigned MAX_SENSOR_FAILS = 10;
    // The SCD4x gives a sample every 5 s. One this old is no reading any more.
    static constexpr TickType_t CO2_SAMPLE_MAX_AGE = configTICK_RATE_HZ * 10;
    // The least time between two starts of its measurement; a start blocks the
    // loop for half a second.
    static constexpr TickType_t CO2_RESTART_INTERVAL = configTICK_RATE_HZ * 15;

    static constexpr TickType_t DIRECTMODE_TIMEOUT = configTICK_RATE_HZ * 60;

    static constexpr unsigned int TESTMODE_MAX_DURATION = 10; // times 10sec
    unsigned int testmode_duration = 0;
    float testmode_heater_power = 0;
    float directmode_fan_internal = 0.0f;

    Fridgecloud& cloud;
    SensirionI2CScd4x scd4x;
    SHTSensor sht21;

    PinOutput out_heater;
    PinOutput out_dehumidifier;
    PinOutput out_co2;
    PwmOutput out_light;
    PwmOutput out_fan_internal;
    PwmOutput out_fan_external;
    PwmOutput out_fan_backwall;

    float co2_turnoff_value = 0.0f;
    uint32_t co2_turnoff_time = 0;
    uint32_t stuck_count = 0;
    uint32_t co2_inject_count = 1;
    uint8_t co2_low_count = 0;

    TickType_t co2_inject_start = 0;
    TickType_t co2_inject_end = 0;
    TickType_t co2_valve_close = 0;
    bool co2_socket_on = false;
    TickType_t co2_socket_close = 0;
    // What the sockets were last told.
    SmartSocketOutputStates socket_states;
    TickType_t pause_start_tick = 0;
    TickType_t pause_duration_ticks = 0;   // 0 == not paused

    TickType_t directmode_timer = 0;

    Avg<100> humidity_avg_short;
    Avg<240> humidity_avg_long;
    Avg<20> co2_avg;
    Avg<10> heater_avg;

    FridgeControllerSettings settings;

    bool is_legacy_board = false;
    bool sensors_valid = false;
    bool co2_warning_triggered = false;
    CompressorRest compressor_rest;
    // The last good SHT readings, NAN before the first; whether the SCD4x's
    // temperature and humidity stand in for the SHT's, and whether that is
    // because the two are too far apart. Both are decided at each SCD4x sample
    // and kept until the next one or until it goes quiet.
    float sht_temperature = NAN;
    float sht_humidity = NAN;
    bool scd_climate = false;
    bool sensors_deviate = false;
    TickType_t co2_sampled_at = 0;
    TickType_t co2_started_at = 0;
    // Whether each external sensor fault was there on the last pass, so that a
    // fault is reported when it appears rather than for as long as it lasts.
    bool sensor_deviation_seen = false;
    bool sensor_fail_seen = false;

    uint8_t fridge_on_fanspeed = 255;
    uint8_t fridge_off_fanspeed = 255;

    struct {
      bool is_day;
      float sunrise_factor;
      float sunset_factor;
      uint32_t timeofday;

      float temperature = 0;
      float target_temperature = 0;
      float humidity = 0;
      float target_humidity = 0;
      // What the loads go by: the readings above, or of two sensors too far
      // apart the one that asks for less.
      float warmest = 0;
      float coldest = 0;
      float dampest = 0;
      float driest = 0;
      float co2 = 0;

      float out_heater = 0;
      float out_dehumidifier = 0;
      float out_humidifier = 0;
      float out_light = 0;
      uint32_t out_co2 = 0;
    } state;

    double heater_temp;
    TickType_t heater_turn_off;
    // Ends each heater pulse from the esp_timer task. The loop task can block
    // for seconds in WiFi/MQTT calls on a bad uplink; a pulse that relied on
    // fastloop() to end it would stay on for that whole time.
    esp_timer_handle_t heater_off_timer = nullptr;

    Pid heater_day_pid;
    Pid heater_night_pid;

    // Overflow-safe maintenance-pause check. Comparing absolute ticks breaks
    // when xTaskGetTickCount() wraps (~49.7 days at 1 kHz); the modular
    // difference stays correct as long as the pause duration is < ~24 days.
    // Clears the duration once expired so a later tick rollover can't
    // re-trigger a long-finished pause.
    bool isPaused() {
      if (pause_duration_ticks == 0) return false;
      if ((xTaskGetTickCount() - pause_start_tick) < pause_duration_ticks) return true;
      pause_duration_ticks = 0;
      return false;
    }

    void startCo2Sensor();
    void updateSensors();
    void checkDayCycle();
    void controlCo2();
    void stopCo2();
    void controlLight();
    void controlDehumidifier();
    void controlDehumidifierExperimental();
    void controlCooling();
    void trackCompressor();
    bool compressorMayRun();
    void controlHumidifier();
    void controlHeater();
    void pulseHeater(float seconds);

    bool modeUsesLight() const;
    bool modeUsesHumidity() const;
    float& targetTemperature(bool day);
    float& targetHumidity(bool day);
    uint32_t maintenanceSecondsLeft() const;
    unsigned int maintenanceMinutesLeft() const;
    void setMaintenance(unsigned int minutes);
    void showMaintenance(UserInterface* ui);
    void showClimateMenu(UserInterface* ui);
    void showSystemMenu(UserInterface* ui);
    void editDayNight(UserInterface* ui, bool day);
    void formatDayNight(bool day, char* buf, size_t size);
    void formatLightTimes(char* buf, size_t size);
    void editLightTimes(UserInterface* ui);
    // The menu, its cursor on "zurück" as every menu's.
    SelectMenu* buildSettingsMenu(UserInterface* ui);

    friend class Dashboard;

  public:
    FridgeController(Fridgecloud& cloud);
    void init() override;
    void loop() override;
    void fastloop() override;
    void initStatusMenu(UserInterface* ui) override;
    void initSettingsMenu(UserInterface* ui) override;
    bool isLightOn() override { return state.out_light > 0; }
    bool maintenanceActive() override { return maintenanceSecondsLeft() > 0; }
    void switchLoadsOff() override;
    void loadSettings(const String& settings);
    std::string serializeSettings();
    void saveAndUploadSettings();
    // The settings as stored, in this device's own form: what
    // saveAndUploadSettings() wrote last, or what was loaded and stored.
    std::string saved_config;

  };

}
