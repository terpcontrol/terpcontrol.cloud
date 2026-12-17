---
area: firmware
devices: fridge
type: fixed
important: true
date: 2026-12-16T08:41:57+01:00
commit: 04a20f50b2d5dcf549a416b38c1b60dcee42ea48
---
The fridge's compressor could start again right after it stopped: its minimum rest was lost around midnight, after a restart, and after a stop by maintenance, off mode, test mode or a mode change. The rest now holds in all these cases, and after a restart the compressor waits out the full rest before it starts.
