#pragma once

#include "automation.h"
#include "output.h"
#include "SHTSensor.h"

#include "esp_sntp.h"


namespace fg {

  struct LightControllerSettings {
      bool mqttcontrol = false;

      uint32_t day = 21600;
      uint32_t night = 79200;
      float max_temperature = 25.0;
      float limit = 100;
      float sunrise = 0;
      float sunset = 0;
  };

  class LightController  : public AutomationController {
    static constexpr uint8_t PIN_LIGHT = 21;

    static constexpr uint8_t PIN_SDA = 23;
    static constexpr uint8_t PIN_SCL = 22;

    static constexpr uint8_t PIN_SENSOR_I2CSCL = 4;
    static constexpr uint8_t PIN_SENSOR_I2CSDA = 15;
    static constexpr uint32_t SENSOR_I2C_FRQ = 10000;

    static constexpr TickType_t SETTING_UPLOAD_DELAY = 1000;

    static constexpr float LIGHT_TEMP_HYST = 1.0f;
    static constexpr float LIGHT_CONTROL_SPEED = 0.01f;

    // Passes in a row without a reading before the failsafe darkens the lamp,
    // as on the controller.
    static constexpr unsigned SENSOR_FAILSAFE_FAILS = 10;
    // The least time between two diary lines about the failed sensor, so a
    // loose contact does not write one every few seconds. The tick of the last
    // line is kept, 0 before the first.
    static constexpr TickType_t SENSOR_FAIL_LOG_INTERVAL = configTICK_RATE_HZ * 15 * 60;
    unsigned sensor_fails = 0;
    TickType_t sensor_fail_logged = 0;

    static constexpr TickType_t DIRECTMODE_TIMEOUT = configTICK_RATE_HZ * 60;
    TickType_t directmode_timer = 0;
    struct {
      bool is_day;
      uint32_t timeofday;

      // NAN until the sensor has given its first reading, and again once the
      // failsafe holds the lamp dark: the light then reports no temperature or
      // humidity, and its overheat protection does not act, instead of both
      // taking a made-up or stale figure for the air. A read that fails before
      // the failsafe keeps the last good one.
      float temperature = NAN;
      float humidity = NAN;

      float out_light = 0.0;
    } state;

    LightControllerSettings settings;


    TickType_t last_menu_update = 0;

    unsigned int testmode_duration = 0;
    Fridgecloud& cloud;
    SHTSensor sht;

    PwmOutput out_light;

    void updateSensors();
    void checkDayCycle();
    void controlLight();
    std::string serializeSettings();
    void saveAndUploadSettings();
    // The settings as stored, in this device's own form: what the save wrote
    // last, or what was loaded and stored.
    std::string saved_config;
    void loadSettings(const String& settings);

  public:
    LightController(Fridgecloud& cloud);
    void init() override;
    void loop() override;
    void fastloop() override;
    void initStatusMenu(UserInterface* ui) override;
    void initSettingsMenu(UserInterface* ui) override;
    bool isLightOn() override { return state.out_light > 0; }
  };

}