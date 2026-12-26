---
"@akariworks/reserve-contracts": patch
"@akariworks/reserve-waitlist": patch
"@akariworks/reserve-payload": patch
"@akariworks/reserve-sdk": patch
---

Match a waitlist window against complete alternative resource sets, such as a practitioner and either room. The earliest eligible start yields one offer for one set. Upgrade all readers and workers to handle both window.resourceIds and window.resourceSets before enabling the new field. Windows containing only singleton sets retain the equivalent resourceIds queue and replay keys.
