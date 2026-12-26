---
"@akariworks/reserve": patch
"@akariworks/reserve-calendar": patch
"@akariworks/reserve-webhooks": patch
---

Preserve completed delivery outcomes during shutdown and surface journal failures even when polling is cancelled. Calendar adapters and webhooks discard unused response bodies without delaying acknowledgment.
