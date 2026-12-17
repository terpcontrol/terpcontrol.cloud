---
area: firmware
devices: all
type: changed
date: 2026-12-10T15:13:49+01:00
commit: 4fb39f6d8da45fd61ad93e1651229ec4f847a23e
---
A device reports its Terp Cam as lost only after about ten minutes without it, not after one missed reply, so a camera that keeps delivering pictures is no longer reported as lost and found again. A guest Wi-Fi or client isolation is named as a possible cause only where the camera never answered on that Wi-Fi.
