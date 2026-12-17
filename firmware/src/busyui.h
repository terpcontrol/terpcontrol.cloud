#pragma once

#include <stdint.h>

namespace fg {

  class UserInterface;

  // The lock the loop task shares with the network task, and what keeps the
  // knob and the display going while the loop task waits on the network.
  //
  // The screens, the controller, the settings and the smart-socket table
  // belong to whoever holds the lock: the loop task holds it everywhere except
  // inside a call marked with a Blocking, and once a pass when the network
  // task asks for it (letNetRun). The network task takes it with a Hold for the
  // smart sockets and gives it up inside every marked call of its own, so a
  // socket that answers slowly holds up neither regulation nor the display.
  // It waits 200 ms for it at most, also to get it back after a marked call:
  // a menu flow keeps the lock for minutes, and the MQTT client has to go on.
  // So after a marked call the network task checks netHolds() before it
  // touches anything shared again.
  //
  // While the loop task is inside a marked call - a socket command from a menu,
  // a camera probe - a task of its own takes the knob's steps, applies them to
  // the screen on top and redraws it (UserInterface::busyFrame); nothing that
  // opens or closes a screen: a press waits for the loop. Inside ui.loop() a
  // marked call gives nothing up, since a screen's own action may be changing
  // the screens.
  //
  // So: a marked call touches none of the shared state, and code that holds a
  // reference into it across a marked call has to expect it changed.
  namespace busyui {

    // From setup(), on the loop task, which holds the lock from then on.
    void begin(UserInterface* ui, int32_t (*take_steps)());

    // At the start of the network task.
    void beginNetTask();
    bool onNetTask();

    // Around ui.loop() and ui.cleanup() in loop().
    void setInUiLoop(bool in_ui_loop);

    // In loop(), once a pass: hands the lock over if the network task waits.
    void letNetRun();

    // Returns whether the call was marked; only then does end() follow.
    bool blockingBegin();
    void blockingEnd();

    class Blocking {
      bool marked;
    public:
      Blocking() : marked(blockingBegin()) {}
      ~Blocking() { if(marked) blockingEnd(); }
      Blocking(const Blocking&) = delete;
      Blocking& operator=(const Blocking&) = delete;
    };

    // The network task's hold on the lock; false while a menu flow keeps it.
    bool holdBegin();
    void holdEnd();
    // Whether the calling task holds the lock - after a marked call on the
    // network task, whether it got it back.
    bool netHolds();

    class Hold {
      bool held;
    public:
      Hold() : held(holdBegin()) {}
      ~Hold() { if(held) holdEnd(); }
      explicit operator bool() const { return held; }
      Hold(const Hold&) = delete;
      Hold& operator=(const Hold&) = delete;
    };
  }
}
