---
area: app
type: fixed
---
Alarms and growing plans no longer wait for a push service or webhook that does not answer. Such a message is given up, usually after 10 seconds, and nobody else's waits for it.
