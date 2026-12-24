#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>

namespace fg { class Fridgecloud; }

// The grow standing in the device's place, as the cloud pushes it with the
// `grow` command, and what the grower does about it at the device: quick diary
// entries and ticked tasks, sent back as `act:` lines on the log topic
// (docs/device-protocol.md, 8.7 and 6.4). Only a device that announces `grow`
// in its caps is ever sent the command, and only a device that received one
// sends `act:` lines, so neither side meets the other's addition unprepared.
//
// Everything here is read by screens drawn on the busyui keeper while the loop
// task may be inside the MQTT client, which is where the command arrives: the
// state and the queue are only touched under one spinlock, and screens work on
// a copy (snapshot()).
namespace grow {

  constexpr size_t MAX_TASKS = 5;
  constexpr size_t NAME_LEN = 21;   // 20 characters and the NUL
  constexpr size_t LABEL_LEN = 19;  // 18 characters and the NUL
  constexpr size_t QUEUE_LEN = 8;
  constexpr size_t LINE_LEN = 72;

  /** The kinds a task can have; the letter is the one on the wire. */
  enum class TaskKind : char { WATER = 'w', FEED = 'f', CHORE = 'c', PLAN = 'p' };

  struct Task {
    char handle[4];
    TaskKind kind;
    char label[LABEL_LEN];   // code page 437, ready to draw
    float litres;            // the amount the task suggests; 0 = none
    int16_t overdue_days;    // 0 = due today
  };

  struct State {
    bool received = false;   // a push has arrived since boot
    uint32_t rev = 0;
    int16_t offset_minutes = 0;
    bool has_grow = false;
    char name[NAME_LEN] = "";
    uint16_t day = 0;
    uint8_t stage = 0;       // index into STAGES of the cloud (grow.cpp)
    uint8_t week = 0;
    Task tasks[MAX_TASKS];
    uint8_t task_count = 0;
    uint16_t open_total = 0;
    uint32_t received_at = 0;  // epoch seconds by the device's clock, 0 = unknown
  };

  /** Takes a `grow` command; returns false for any other action. */
  bool handleCommand(const JsonDocument& command);

  /** A copy of the state, consistent even while a push is being taken. */
  State snapshot();

  /** Whether the cloud has ever pushed a grow since boot: the grow screens
   *  exist only then. */
  bool available();

  /** The stage's name in the display language ("Bl\x81te"). */
  const char* stageName(uint8_t stage);

  enum class Quick : uint8_t { WATER, FEED, TRAINING, NOTE };

  enum class Queued : uint8_t {
    OK,
    NO_CLOCK,   // the device's clock was never set: the entry would carry no honest time
    FULL,       // QUEUE_LEN entries wait for a connection already
  };

  /** A quick entry; `value` is litres for water and feed, the canned text's
   *  number for training and note. */
  Queued queueEntry(Quick kind, float value);

  /** A task ticked; `litres` for a watering or feeding task, else 0. It leaves
   *  the shown list at once, and the cloud's next push confirms it. */
  Queued queueDone(const char* handle, float litres);

  /** Entries that have not reached the log queue yet. */
  uint8_t pending();

  /** Hands waiting entries to the log queue while connected; call from the
   *  loop task, which owns the cloud client. */
  void loop(fg::Fridgecloud& cloud);

  /** The caps word this module adds to `hardware-info:caps`. */
  constexpr const char* CAP = "grow";

  /** UTF-8 to the display's code page 437: German and Spanish letters, the degree
   *  sign and the middle dot; everything else outside ASCII becomes '?'. */
  void toDisplay(char* dst, size_t size, const char* utf8);
}
