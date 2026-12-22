#pragma once

#include "fridgecloud.h"
#include <SensirionI2CScd4x.h>
#include "SHTSensor.h"
#include "output.h"
#include "automation.h"
#include "daisychain.h"

#include "fghmi.h"
#include "pid.h"


namespace fg {

  struct PlugControllerSettings {

    struct Timerslot {
      uint32_t ontime;
      uint32_t duration;
    };

    static constexpr const char* MODE_TIMER = "timer";
    static constexpr const char* MODE_HEAT = "heater";
    static constexpr const char* MODE_COOL = "cooler";
    static constexpr const char* MODE_HUMIDIFY = "humidify";
    static constexpr const char* MODE_DEHUMIDIFY = "dehumidify";
    static constexpr const char* MODE_CO2 = "co2";
    static constexpr const char* MODE_WATERING = "watering";
    static constexpr const char* MODE_OFF = "off";

    static constexpr const char* CO2MODE_CONST = "const";
    static constexpr const char* CO2MODE_PERIODIC = "periodic";

    bool mqttcontrol = false;

    bool usedaynight = false;
    struct {
      uint32_t day = 21600;
      uint32_t night = 79200;
    } daynight;

    struct {
      std::vector<Timerslot> timeframes;
    } timer;

    struct {
      struct {
        float on = 25.0;
        float off = 30.0;
      } day;
      struct {
        float on = 25.0;
        float off = 30.0;
      } night;
    } heater;

    struct {
      struct {
        float on = 25.0;
        float off = 30.0;
      } day;
      struct {
        float on = 25.0;
        float off = 30.0;
      } night;
    } cooler;

    struct {
      struct {
        float on = 25.0;
        float off = 30.0;
      } day;
      struct {
        float on = 25.0;
        float off = 30.0;
      } night;
    } humidify;

    struct {
      struct {
        float on = 25.0;
        float off = 30.0;
      } day;
      struct {
        float on = 25.0;
        float off = 30.0;
      } night;
    } dehumidify;
    struct {
      String mode = CO2MODE_CONST;
      uint32_t period = 60;
      uint32_t duration = 10;
      float on = 600;
      float off = 1000;
    } co2;

    // Off unless a document switches them on: a protection read from an
    // uninitialised member would switch the socket off at random.
    struct {
      struct {
        bool enabled = false;
        float limit = 30;
        float hysteresis = 1;
      } overtemperature;

      struct {
        bool enabled = false;
        float limit = 10;
        float hysteresis = 1;
      } undertemperature;

      struct {
        bool enabled = false;
        float min_on = 0;
        float min_off = 0;
      } time;
    } limits;

    String workmode = MODE_OFF;
    String fan = "";

    void print() const;
  };


  class PlugController : public AutomationController {
    static constexpr uint8_t PIN_RELAIS = 21;

    static constexpr uint8_t PIN_SDA = 23;
    static constexpr uint8_t PIN_SCL = 22;

    static constexpr uint8_t PIN_SENSOR_I2CSCL = 4;
    static constexpr uint8_t PIN_SENSOR_I2CSDA = 15;
    static constexpr uint32_t SENSOR_I2C_FRQ = 10000;

    static constexpr uint8_t PIN_SLAVE_I2CSCL = 12;
    static constexpr uint8_t PIN_SLAVE_I2CSDA = 13;
    static constexpr uint32_t SLAVE_I2C_FRQ = 10000;

    static constexpr double HEATER_MAX_TEMPERATURE = 80.0;
    static constexpr double HEATER_PID_P = 0.5;
    static constexpr double HEATER_PID_I = 0.001;
    static constexpr double HEATER_PID_D = 100.0;

    static constexpr uint8_t SENSOR_TYPE_NONE = 0;
    static constexpr uint8_t SENSOR_TYPE_SHT = 1;
    static constexpr uint8_t SENSOR_TYPE_SCD = 2;
    static constexpr uint8_t SENSOR_TYPE_SLAVE = 3;

    static constexpr unsigned MAX_SENSOR_FAILS = 10;
    // An SCD4x gives a sample every 5 s.
    static constexpr TickType_t SCD_SAMPLE_TIMEOUT = configTICK_RATE_HZ * 20;

    // As many timer windows as the app and the server take (MOST_TIMER_WINDOWS);
    // from 20 on the stored settings no longer fit the document they are read into.
    static constexpr size_t MAX_TIMEFRAMES = 8;

    static constexpr TickType_t CO2_INJECT_PERIOD = configTICK_RATE_HZ * 300.0;
    static constexpr TickType_t CO2_INJECT_DURATION = configTICK_RATE_HZ * 0.25;
    static constexpr TickType_t CO2_INJECT_DELAY = configTICK_RATE_HZ * 300.0;
    static constexpr float CO2_LEVEL_CRITICAL = 200.0;

    static constexpr unsigned int TESTMODE_MAX_DURATION = 10; // times 10sec
    unsigned int testmode_duration = 0;
    float testmode_heater_power = 0;

    static constexpr TickType_t DIRECTMODE_TIMEOUT = configTICK_RATE_HZ * 60;
    TickType_t directmode_timer = 0;


    Fridgecloud& cloud;
    SensirionI2CScd4x scd4x;
    SHTSensor sht21;

    DaisyMaster daisymaster;
    DaisySlave daisyslave;

    // PinOutput out_heater;
    // PinOutput out_dehumidifier;
    // PinOutput out_co2;
    // PwmOutput out_light;
    // PwmOutput out_fan_internal;
    // PwmOutput out_fan_external;
    // PwmOutput out_fan_backwall;

    PinOutput out_relais;

    float co2_turnoff_value = 0.0f;
    uint32_t co2_turnoff_time = 0;
    uint32_t stuck_count = 0;

    TickType_t co2_inject_start = 0;

    Avg<300> humidity_avg;
    // Avg<300> co2_avg;

    PlugControllerSettings settings;

    bool is_legacy_board = false;
    bool sensors_valid = false;
    TickType_t last_scd_sample = 0;
    bool co2_warning_triggered = false;
    uint8_t co2_low_count = 0;

    uint8_t fridge_on_fanspeed = 255;
    uint8_t fridge_off_fanspeed = 255;

    struct {
      bool is_day;
      uint32_t timeofday;

      uint8_t sensor_type = 0;

      float temperature = 0;
      float humidity = 0;
      float co2 = 0;

      float out = 0;
    } state;

    double heater_temp;
    TickType_t heater_turn_off;

    Pid heater_day_pid;
    Pid heater_night_pid;

    void updateSensors();
    void checkDayCycle();
    void controlHumidifier();
    void controlDehumidifier();
    void controlCooler();
    void controlHeater();
    void controlCo2();
    void controlTimer();
    bool initSensor();

    void checkLimits(uint8_t output);

    // Every switch of the relay goes through here: the least times count from
    // when it really changed, whoever changed it.
    void switchRelay(uint8_t value);
    TickType_t last_turn_on = 0;
    TickType_t last_turn_off = 0;

    // A timer window by its place in the list, null once the list is shorter:
    // settings from the cloud replace it while the menu is open.
    PlugControllerSettings::Timerslot* timerslot(size_t slot) {
      return slot < settings.timer.timeframes.size() ? &settings.timer.timeframes[slot] : nullptr;
    }

  public:
    PlugController(Fridgecloud& cloud);
    void init() override;
    void loop() override;
    void fastloop() override;
    void initStatusMenu(UserInterface* ui) override;
    void initSettingsMenu(UserInterface* ui) override;
    // The relay can drive any load, including a light, so only allow the
    // recovery reboot while the relay is off.
    bool isLightOn() override { return state.out > 0; }
    void loadSettings(const String& settings);
    std::string serializeSettings();
    void saveAndUploadSettings();
    // The settings as stored, in this device's own form: what the save wrote
    // last, or what was loaded and stored.
    std::string saved_config;

  };

}
