---
area: firmware
devices: all
type: fixed
date: 2026-12-13T13:18:14+01:00
commit: a85c2741c974f57fc5400d4874666727c3f563f6
---
Some devices restarted again and again while a Terp Cam was paired, most likely from the power supply dipping under load. A fridge now switches its loads off while it pairs or resets a camera, and a device that restarts three times in a row while passing on the camera's stream pauses it for 15 minutes, up to 6 hours, and says so in the diary.
