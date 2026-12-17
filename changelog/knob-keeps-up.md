---
area: firmware
devices: all
type: fixed
date: 2026-12-16T08:49:13+01:00
commit: 00da26dad510e6af4afb1c0531c4ac6fa2194f23
---
The knob could do nothing for up to eight seconds and lose steps while the device waited on the network or a smart socket. It now reacts at once and the display follows it. Letting go of the button after a long press no longer also counts as a press.
