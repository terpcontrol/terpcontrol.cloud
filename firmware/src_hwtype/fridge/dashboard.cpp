#include "dashboard.h"
#include "fridge.h"
#include "icons.h"
#include "growui.h"

namespace fg {

  Dashboard::Dashboard(FridgeController* fridge, UserInterface* ui) : CardHome(ui), fridge(*fridge) {}

  // Tag and Nacht exist in the modes with a light; drying and germination
  // hold the night's targets throughout.
  bool Dashboard::dayNightTemperature() { return fridge.modeUsesLight(); }
  bool Dashboard::dayNightHumidity() { return fridge.modeUsesLight() && fridge.modeUsesHumidity(); }
  float Dashboard::targetTemperature(bool day) { return fridge.targetTemperature(day); }
  float Dashboard::targetHumidity(bool day) { return fridge.targetHumidity(day); }
  bool Dashboard::hasLight() { return fridge.modeUsesLight(); }
  void Dashboard::formatLightTimes(char* buf, size_t size) { fridge.formatLightTimes(buf, size); }
  float Dashboard::lightOutput() { return fridge.state.out_light; }
  bool Dashboard::isDay() { return fridge.state.is_day; }
  unsigned int Dashboard::maintenanceMinutesLeft() { return fridge.maintenanceMinutesLeft(); }
  void Dashboard::openMenu() { fridge.buildSettingsMenu(ui); }
  void Dashboard::openMaintenance() { fridge.showMaintenance(ui); }
  void Dashboard::openDayNight(bool day) { fridge.editDayNight(ui, day); }
  void Dashboard::openLightTimes() { fridge.editLightTimes(ui); }

  void Dashboard::drawHome() {
    auto& display = UserInterface::display;
    const auto& state = fridge.state;
    const auto& settings = fridge.settings;
    // While a grow stands in the place, Home says where it is: "Tag 29 · Blüte".
    char title[32];
    drawHeader(growTitle(title, sizeof(title)) ? title : tr(Text::FRIDGE));
    display.setTextColor(SSD1306_WHITE);

    char value[16], line[24];
    formatNumber(value, sizeof(value), state.temperature, 1);
    const int16_t end = drawLarge(0, 13, value, L_deg "C");
    formatNumber(value, sizeof(value), state.humidity, 0);
    const int16_t humidity_x = end + 6 > 74 ? end + 6 : 74;
    drawLarge(humidity_x, 13, value, "%");

    display.setTextSize(1);
    if(settings.workmode == FridgeControllerSettings::MODE_OFF) {
      display.setCursor(0, 32);
      display.write(tr(Text::REGULATION_OFF));
    }
    else {
      // The targets in force now, sunrise and sunset ramps included.
      const float temperature = state.target_temperature;
      formatCompact(value, sizeof(value), temperature, degreesPrecision(temperature), L_deg "C");
      snprintf(line, sizeof(line), tr(Text::TARGET_VALUE), value);
      display.setCursor(0, 32);
      display.write(line);
      if(fridge.modeUsesHumidity()) {
        formatCompact(value, sizeof(value), state.target_humidity, 0, "%");
        snprintf(line, sizeof(line), tr(Text::TARGET_VALUE), value);
        display.setCursor(humidity_x, 32);
        display.write(line);
      }
    }

    if(fridge.sensors_valid) {
      formatCompact(value, sizeof(value), state.co2, 0, "ppm");
    }
    else {
      snprintf(value, sizeof(value), "--");
    }
    snprintf(line, sizeof(line), "CO2 %s", value);
    display.setCursor(0, 43);
    display.write(line);

    display.drawBitmap(humidity_x, 43, state.is_day ? ICON8_SUN.bits : ICON8_MOON.bits, 8, 8, SSD1306_WHITE);
    if(state.out_light > 0) {
      formatCompact(value, sizeof(value), state.out_light, 0, "%");
    }
    else {
      snprintf(value, sizeof(value), "%s", tr(Text::OFF));
    }
    display.setCursor(humidity_x + 11, 43);
    display.write(value);
  }

}
