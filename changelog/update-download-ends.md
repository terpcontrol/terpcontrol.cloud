---
area: firmware
devices: all
type: fixed
important: true
---
A firmware download that broke off could leave the device at "updating..." with its outputs off and the knob dead until it was unplugged. It now gives up after 30 seconds without data, says "update failed" on the display, goes on regulating and tries again later.
