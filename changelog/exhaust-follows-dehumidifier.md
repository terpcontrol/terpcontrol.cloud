---
area: firmware
devices: fridge, controller
type: changed
important: true
action: If your "Exhaust" socket kept the tent from getting too warm, watch the tent temperature after the update.
date: 2026-12-10T17:34:29+01:00
commit: 6cbf80282beef1f58b03a0def333372781071245
---
The "Exhaust" socket switches exactly like the "Dehumidifier" socket in every mode; it no longer switches on by itself when it gets too warm. A "Humidifier" socket runs only in greenhouse mode and germination: on below the target minus the band, off at the target. In germination the device cools again, and an update switches the "Humidifier" socket off too.
