#pragma once

#include "cardhome.h"

namespace fg {

  class ControllerController;

  /** The controller's Home (cardhome.h), as the fridge's: temperature and
   *  humidity large with their targets, CO2 and the light beneath, the cards
   *  round it. */
  class Dashboard: public CardHome {
    ControllerController& controller;

  protected:
    bool dayNightTemperature() override;
    bool dayNightHumidity() override;
    float targetTemperature(bool day) override;
    float targetHumidity(bool day) override;
    bool hasLight() override;
    void formatLightTimes(char* buf, size_t size) override;
    float lightOutput() override;
    bool isDay() override;
    unsigned int maintenanceMinutesLeft() override;
    void drawHome() override;
    void openMenu() override;
    void openMaintenance() override;
    void openDayNight(bool day) override;
    void openLightTimes() override;

  public:
    // A pointer, not a reference: UserInterface::push copies its arguments.
    Dashboard(ControllerController* controller, UserInterface* ui);
  };

}
