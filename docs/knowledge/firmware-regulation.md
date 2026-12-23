---
summary: Changing how a fridge or tent controller regulates, or explaining it in the app - day and night by UTC, the work modes, ramps, CO2 dosing, heat dimming of the lamp, the dehumidifier and cooling rules, and the quirks left as they are
updated: 2026-12-23
source: a report from the field that the controller's greenhouse mode was missing in the app (2026-12-22); the audit session's firmware runs and the development light (2026-12-22); the compressor rest read in fridge.cpp after the PR #281 review (2026-12-13); Ives on the exhaust and the humidifier (2026-12-01); agent sessions 2026-10-01..04 that read fridge.cpp and controller.cpp for the app's help texts; Chris (2026-08-20, heater); checked against the code on 2026-10-08; Chris (second light, CO2 at night, 2026-09-28); Chris (back-wall fan in dry, 2026-12-10)
paths:
  - firmware/src_hwtype/fridge/**
  - firmware/src_hwtype/controller/**
---
# Firmware regulation: fridge and controller

How `firmware/src_hwtype/fridge/fridge.cpp` and `firmware/src_hwtype/controller/controller.cpp` turn the settings
document into outputs. Keys and defaults are in [device-protocol.md 7.1](../device-protocol.md#71-keys-per-hardware-type),
what each smart-socket role follows (humidifier, exhaust ...) in
[6.3](../device-protocol.md#63-the-socket-table-chunked-and-reassembled), the heater, the safety stops and the failsafe
in [firmware.md](firmware.md#safety-stops-and-failsafe).

A fridge drives its own pins: one compressor (the output the firmware calls the dehumidifier - it cools and dries;
the cabinet has no separate dehumidifier), heater, CO2 valve, lamp and three fans (clip `fan-external`, inner
`fan-internal`, back wall `fan-backwall`). A tent controller drives only its lamp and everything else through smart
sockets; it cannot cool by itself.

On a fridge the cloud writes some figures itself (`server/src/modules/device-protocol/class-rules.ts`):
`daynight.linearChange` 1, `co2.sunsetOff` 1, the dehumidifier tuning from the humidity target, and a compressor
rest of at least 240 s.

## Day and night

- Day and night come from the UTC clock alone; the window arithmetic, which modes have a day, and the windows the
  cloud rewrites because the ramps would misread them are in
  [device-protocol.md 7.3](../device-protocol.md#73-times-of-day).
- By day the day temperature and humidity hold, together with `co2.target` and `lights.limit`; by night the night
  values.
- The lamp can be dark inside the window without it becoming night: `lights.limit` 0, heat dimming, a light override
  from the cloud (it sets only the output), the maintenance light.

## Work modes

`MODE_*` in `fridge.h` and `controller.h`; `off` is the default, so a device nobody has set regulates nothing.

| Mode | What runs |
| --- | --- |
| `small`, `full` | Standard: lamp, CO2 by day, dehumidifying, heating. On a fridge `full` (energy saving) differs only in the back-wall fan while the compressor rests: off instead of 50 %; both run it at 100 % while the compressor runs. A controller reads `full` as `small` |
| `temp` | Greenhouse: lamp, CO2, heating; the compressor (controller: the dehumidifier output) only cools - on above target + 0.8 °C, off below target + 0.3 °C; nothing dehumidifies, only a humidifier socket holds the humidity (see Humidifier). The app offers it on controllers too, as their display does: it was left out once because the dehumidifier and exhaust sockets become the tent's cooling, yet `breed` does the same there, and a controller set to `temp` at the display showed a mode the app would not offer back (a report from the field, 2026-12-22) |
| `breed` | Germination: night temperature around the clock, dark, no CO2. Heats, cools with the dehumidifier output (a fridge's compressor, a tent's dehumidifier and exhaust sockets) as `temp` does, and humidifies |
| `dry` | Drying: night temperature and humidity around the clock, dark, no CO2; dehumidifies and heats. On a fridge the back-wall fan is off while the compressor rests and at 100 % while it runs: blowing over the cold evaporator in a rest carries its condensate back into the air and drives the humidity far above the band |
| `off`, unknown, `exp` | Nothing is regulated; outputs off (a fridge also stops its fans). A number such as `2` reads as unknown |

## Ramps and CO2

- `lights.sunrise` and `lights.sunset` are ramps in minutes inside the window (15 by default). A fridge glides its
  temperature and humidity targets through them when `daynight.linearChange > 0`; a controller switches at once.
- CO2 is dosed by day - and with `co2.night` at night too, for roots in deep water culture, which breathe round the
  clock (Chris, 2026-09-28) - while the mean of 20 readings is below `co2.target` and the device is not in
  maintenance, and stops above target + 300 ppm. Controller (only with its SCD sensor): the valve socket opens 2 s
  every 120 s. Fridge: a 0.2 s pulse every 120 s that doubles while CO2 stays low and halves once it is reached; with
  `co2.sunsetOff` no dosing during the evening ramp (a rule by day only: with `co2.night` dosing resumes at night). The reported `co2` output is valve-open time in ticks, not
  openings.
- The valve never opens on a missing or frozen reading: once the last sample is 10 s old (the sensor gives one every
  5 s) the mean is thrown away, and an empty mean keeps the valve shut, a fridge's CO2 socket with it. Before, it read as a real low value.
- A controller keeps `co2.target` while it has no reading. It used to write 0 into its settings whenever a document
  arrived before the sensor's first sample, so after a boot without the cloud, or a settings change during a sensor
  fault, no CO2 was dosed until the cloud sent the target again - and a change at the device's menu uploaded the 0.

## Lamp

- Heat dimming: from the day target (on a fridge the gliding target) + 1 °C it dims linearly to 15 % at + 2 °C, holds
  15 %, and is off above + 7 °C. On a fridge whose two sensors are far apart the warmer one counts
  ([firmware.md](firmware.md#safety-stops-and-failsafe)). The output follows its target by 1 % of the gap per second.
- In maintenance the lamp is capped at 15 % by day; `lights.maintenanceOn` (read by the fridge only) holds it at 15 %
  whatever the time.
- A second light on a `secondary_light` socket (typically an under-canopy bar) is not a copy of the lamp (Chris,
  2026-09-28): it comes on in the middle of the sunrise ramp and goes off in the middle of the sunset ramp - a hard
  switch cannot follow a dimmed ramp, and following the lamp to the end kept it on through the whole sunset - and it
  stays off in maintenance, whatever the lamp does, so it does not dazzle whoever works under it. A light override
  holds it like the lamp. Controller: `state.light_ramp`; fridge: `sunrise_factor` / `sunset_factor`, each ≥ 0.5.

## Dehumidifier and cooling

- Dehumidifying (on a fridge the compressor) starts when the humidity is above target + `targetHumidityDiff`, and
  stops when the mean of 100 readings (240 with `useLongHumidityAvg > 0`) is below target, or after
  `maxDehumidifySeconds` (0 means no limit), counted from the start of the run. It was counted from the wish to run,
  so the rest waited out first came off the run: a limit as long as the rest left runs of seconds. It is held off once the air is more than 1 °C below the temperature
  target, until it is back above it, because the compressor cools as it dries.
- `minimalDehumidifierOffTime` is the least rest between runs, cooling included; it keeps the compressor from
  short-cycling. The firmware defaults to 240 s and clamps nothing; the cloud holds a fridge at 240 s or more
  (`MIN_COMPRESSOR_REST_SECONDS`).
- The rest counts from whatever stopped the compressor (`CompressorRest` in `src/automation.h`, for both types): the
  regulation, maintenance, mode "Aus", the sensor failsafe, on a fridge also test mode, direct control, or the loads
  switched off for pairing - so a mode that starts it next waits too; only test mode and direct control switch it on
  by command, without waiting. It is kept on the time since boot (`esp_timer_get_time()`), not on the time of day, so
  it holds across 00:00 UTC and a clock that SNTP or the menu sets; `maxDehumidifySeconds` is measured the same way.
  After every boot the full rest runs before the first start: the module cannot tell how long its power was gone, and
  a reset from a supply dip under a running compressor (`POWERON`) must not be followed by the same inrush at once. A
  controller does not know what hangs on the socket, so an exhaust waits the same rest as a dehumidifier. A socket
  overridden from the cloud is outside this: the controller tracks its own output.
- Cooling (`temp`, `breed`): on above target + 0.8 °C, off below target + 0.3 °C, with the same rest; the
  back-wall fan runs at 100 %.
- Every dehumidifying mode on a fridge (`full`, `small`, `dry`) sets the back-wall fan's speeds for compressor run
  and rest itself on every pass. `dry` used to inherit them from the mode before, which after a reboot meant the
  default of 100 % in the rests too (Chris, 2026-12-10).
- An exhaust socket follows the dehumidifier output in every mode: one output under two names, a fridge's socket
  called a dehumidifier and a tent's an exhaust (Ives, 2026-12-01).

## Humidifier

- `controlHumidifier`, switched like a plug's humidifier and only in `temp` and `breed`: on below the humidity target
  minus `targetHumidityDiff`, off at the target, holding between - no averaging, rest, run limit or temperature
  condition, and no lower limit to the band, so a band of 0 switches at the target itself. Off in every other mode,
  in maintenance and on a sensor failure. It drives no pin of its own, only humidifier sockets (Ives, 2026-12-01).

## Quirks

- Left in the firmware on purpose, and explained in the app (2026-10-03): the ramp arithmetic around 00:00 UTC
  ([device-protocol.md 7.3](../device-protocol.md#73-times-of-day)) - a controller's window across midnight UTC has
  no morning ramp, and an off time within one ramp length after 00:00 UTC or an on time within one ramp length
  before it cuts that ramp short - and an unknown work mode, or `exp`, regulating nothing.
- A lamp module without a working sensor stays dark by design (heat protection), whatever its schedule says. It writes
  one `message-ext-sensor-fail` line and stays online (seen on the development light, 2026-12-22).
