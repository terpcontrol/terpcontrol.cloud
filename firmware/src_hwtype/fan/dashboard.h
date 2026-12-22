#pragma once

#include "userinterface.h"
#include "growui.h"

namespace fg {

  class Dashboard: public MenuItem {
    float* temperature;
    float* humidity;
    float* speed;
    float* rpm;
    bool* day;

    std::function<void(void)> callback = nullptr;

    // Right of Home the grow's cards, once the cloud has pushed a grow.
    UserInterface* ui;
    GrowCards cards;

  public:
    Dashboard(float* temperature, float* humidity, float* speed, float* rpm, bool* day, UserInterface* ui);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
    void backToStart() override { cards.home(); }

    template<class T>
    void onEnter(T&& cb) {
      callback = cb;
    }
  };

}