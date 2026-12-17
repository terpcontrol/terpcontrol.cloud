---
area: firmware
devices: all
type: changed
date: 2026-12-17T17:58:20+01:00
commit: eda08627000896795e9764f7e6cfc8d3cb0b6c73
---
In the device menu a press alone never changes anything: every menu opens on "zurück", an action takes a turn of the knob first, and a long press goes back. Editors show the previous value, and saving an unchanged setting writes nothing. The fan keeps a menu change made offline across a restart.
