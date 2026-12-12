#pragma once

#include "fghmi.h"

/**
 * Serial console: read the display and turn and press the knob over the USB
 * serial port, for somebody - or a script - who cannot stand in front of the
 * device. `device-console.sh` (repository root) speaks it; the procedure is in
 * docs/knowledge/testing-real-devices-and-data.md.
 *
 * Commands are lines starting with '!', each with an id of the caller's choice
 * that every answer repeats, so the answers can be picked out of the log the
 * same port carries:
 *
 *   !dsp <id>             the display as it is once every queued key is done:
 *                         @@DSP <id> B depth=<n> asleep=<0|1> fb=<bytes> txt=<bytes> crc=<crc32>
 *                         @@DSP <id> D <i> <base64 of 48 payload bytes>   (as many as needed)
 *                         @@DSP <id> E
 *                         The payload is the SSD1306 framebuffer (128x64, one byte per
 *                         8 pixels of a column, page by page) followed by the text the
 *                         frame printed (RecordingDisplay); crc is the zlib CRC-32 of it.
 *   !key <id> <keys...>   queues knob actions, one per UI tick: < (turn left = previous),
 *                         > (right = next), p (press), h (hold, the long press), w (wake a
 *                         dark display, or keep a lit one lit for the keys after it). A count
 *                         repeats a key: <3. Answers @@KEY <id> ok <queued> or @@ERR <id> <why>.
 *
 * A line that starts with 'r' restarts the device, as an 'r' always did. The
 * firmware before the console restarted on an 'r' anywhere in what it read, so
 * no command, key or id contains one: sent to a release build or an old
 * device they do nothing.
 * Only in development builds: FW_SERIAL_CONSOLE=1 ./build-fw.sh defines
 * SERIAL_CONSOLE (firmware/dev-build.sh). Releases leave it out - the firmware
 * is tight on flash, and it is a development tool - and keep the old
 * restart-on-any-'r'.
 */
namespace fg {
  namespace console {
    /** Reads what came in over the serial port; call it from loop(). */
    void readSerial();
    /** Hands the UI the next queued key; call it right before ui.loop(). */
    void beforeUiLoop(UserInterface& ui);
    /** Answers a pending !dsp once the screen has settled; call it right after ui.loop(). */
    void afterUiLoop(UserInterface& ui);
  }
}
