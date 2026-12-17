#include "dashboard.h"
#include "controller.h"
#include "icons.h"
#include "growui.h"

namespace fg {

  Dashboard::Dashboard(ControllerController* controller, UserInterface* ui) : CardHome(ui), controller(*controller) {}

  // Tag and Nacht exist in the modes with a light; drying and germination
  // hold the night's targets throughout.
  bool Dashboard::dayNightTemperature() { return controller.modeUsesLight(); }
  bool Dashboard::dayNightHumidity() { return controller.modeUsesLight() && controller.modeUsesHumidity(); }
  float Dashboard::targetTemperature(bool day) { return controller.targetTemperature(day); }
  float Dashboard::targetHumidity(bool day) { return controller.targetHumidity(day); }
  bool Dashboard::hasLight() { return controller.modeUsesLight(); }
  void Dashboard::formatLightTimes(char* buf, size_t size) { controller.formatLightTimes(buf, size); }
  float Dashboard::lightOutput() { return controller.state.out_light; }
  bool Dashboard::isDay() { return controller.state.is_day; }
  unsigned int Dashboard::maintenanceMinutesLeft() { return controller.maintenanceMinutesLeft(); }
  void Dashboard::openMenu() { controller.initSettingsMenu(ui); }
  void Dashboard::openMaintenance() { controller.showMaintenance(ui); }
  void Dashboard::openDayNight(bool day) { controller.editDayNight(ui, day); }
  void Dashboard::openLightTimes() { controller.editLightTimes(ui); }

  void Dashboard::drawHome() {
    auto& display = UserInterface::display;
    const auto& state = controller.state;
    const auto& settings = controller.settings;
    // While a grow stands in the place, Home says where it is: "Tag 29 · Blüte".
    char title[32];
    drawHeader(growTitle(title, sizeof(title)) ? title : tr(Text::CONTROLLER));
    display.setTextColor(SSD1306_WHITE);

    char value[16], line[24];
    int16_t humidity_x = 74;
    if(state.sensor_type == ControllerController::SENSOR_TYPE_NONE) {
      display.setTextSize(1);
      printCentered(tr(Text::NO_SENSOR), 17);
    }
    else {
      formatNumber(value, sizeof(value), state.temperature, 1);
      const int16_t end = drawLarge(0, 13, value, L_deg "C");
      formatNumber(value, sizeof(value), state.humidity, 0);
      if(end + 6 > humidity_x) humidity_x = end + 6;
      drawLarge(humidity_x, 13, value, "%");
    }

    display.setTextSize(1);
    if(settings.workmode == ControllerControllerSettings::MODE_OFF) {
      display.setCursor(0, 32);
      display.write(tr(Text::REGULATION_OFF));
    }
    else {
      // The targets in force now: the day's by day, else the night's - which
      // germination and drying hold all the time.
      const float temperature = state.is_day ? settings.day.temperature : settings.night.temperature;
      formatCompact(value, sizeof(value), temperature, roundf(temperature) == temperature ? 0 : 1, L_deg "C");
      snprintf(line, sizeof(line), tr(Text::TARGET_VALUE), value);
      display.setCursor(0, 32);
      display.write(line);
      if(controller.modeUsesHumidity()) {
        formatCompact(value, sizeof(value), state.is_day ? settings.day.humidity : settings.night.humidity, 0, "%");
        snprintf(line, sizeof(line), tr(Text::TARGET_VALUE), value);
        display.setCursor(humidity_x, 32);
        display.write(line);
      }
    }

    // CO2 only with a sensor that measures it.
    if(controller.hasCo2Sensor()) {
      if(controller.sensors_valid) formatCompact(value, sizeof(value), state.co2, 0, "ppm");
      else snprintf(value, sizeof(value), "--");
      snprintf(line, sizeof(line), "CO2 %s", value);
      display.setCursor(0, 43);
      display.write(line);
    }

    display.drawBitmap(humidity_x, 43, state.is_day ? ICON8_SUN.bits : ICON8_MOON.bits, 8, 8, SSD1306_WHITE);
    if(state.out_light > 0) formatCompact(value, sizeof(value), state.out_light, 0, "%");
    else snprintf(value, sizeof(value), "%s", tr(Text::OFF));
    display.setCursor(humidity_x + 11, 43);
    display.write(value);
  }

}
