---
area: firmware
devices: fridge, controller
type: internal
date: 2026-12-10T15:13:49+01:00
commit: 4fb39f6d8da45fd61ad93e1651229ec4f847a23e
---
A smart socket that does not answer is written to the diary once, after three failed commands in a row, instead of at every failed command. In the app its state still turns unknown at the first failure.
