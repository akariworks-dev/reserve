---
"@akariworks/reserve-recurrence": patch
---

Recheck visit start times before returning a series preview. Recalculate availability once if a proposed visit has already elapsed, so it cannot consume quota or block later visits. Report missed source, destination and notice deadlines in bulk move previews.
