#pragma once

namespace fg {

  inline double clamp(double min, double max, double value) {
    return value < min ? min : value > max ? max : value;
  }

  inline double linstep(double min, double max, double value) {
    return clamp(0, 1, (value - min) / (max - min));
  }

}