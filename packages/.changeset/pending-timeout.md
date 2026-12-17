---
"@akariworks/reserve": minor
---

Add an optional server-side `pendingMs` confirmation window. The timeout starts
when a booking enters pending status, including hold conversions and waitlist
acceptance. Moving an active pending booking cannot extend its deadline while
the rule is enabled. Existing configurations retain their previous behavior.
