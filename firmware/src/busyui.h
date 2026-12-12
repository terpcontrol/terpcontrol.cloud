#pragma once

#include <stdint.h>

namespace fg {

  class UserInterface;

  // Keeps the knob and the display going while the loop task waits on the
  // network.
  //
  // The screens belong to the loop task, and a smart socket that answers
  // slowly, a tunnel connection to a camera that does not answer or an MQTT
  // publish on a congested uplink holds that task for seconds: the display
  // froze, and before the knob was read by interrupt its steps were lost.
  // Calls like that are marked with a Blocking. While the loop task is inside
  // one, and only then, a task of its own takes the knob's steps, applies them
  // to the screen on top and redraws it (UserInterface::busyFrame) - nothing
  // that opens or closes a screen: a press waits for the loop. A mutex the loop
  // task holds everywhere else is what keeps the two apart, so a marked call
  // must not touch the screens itself, and one made from a screen's own action
  // (inside ui.loop()) leaves them alone.
  namespace busyui {

    // From setup(), on the loop task, which holds the screens from then on.
    void begin(UserInterface* ui, int32_t (*take_steps)());

    // Around ui.loop() and ui.cleanup() in loop().
    void setInUiLoop(bool in_ui_loop);

    // Returns whether the call was marked; only then does end() follow.
    bool blockingBegin();
    void blockingEnd();

    // For EspMQTTClient::setBlockingHook.
    void mqttPublishHook(bool entering);

    // Free stack the keeper never touched, for the health line.
    uint32_t stackHighWater();

    class Blocking {
      bool marked;
    public:
      Blocking() : marked(blockingBegin()) {}
      ~Blocking() { if(marked) blockingEnd(); }
      Blocking(const Blocking&) = delete;
      Blocking& operator=(const Blocking&) = delete;
    };
  }
}
