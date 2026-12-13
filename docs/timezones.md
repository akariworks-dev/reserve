# Timezones

Use the room’s time zone to look up available dates. Display the time zone next to each slot so customers know what 10:30 means.

## Business timezone

Set `timezone` to the room’s IANA timezone. It decides when a shift starts, which day `date=YYYY-MM-DD` refers to and where full-day bookings begin and end.

```typescript
payloadReserve({
  timezone: 'Europe/London',
})
```

The default is `UTC`. The server uses `Intl` for timezone calculations. Admin components can read the setting from `config.admin.custom.reservationTimezone`.

**Date-only schedule fields are not re-keyed in this zone.** `exceptions[].date`/`endDate` and `manualSlots[].date` name a calendar day; the day is the UTC calendar date of the stored value, which is what both the admin day picker (noon UTC) and a bare `'2025-12-25'` written through the API encode. Before 4.1.1 they were re-keyed in the business zone, so `'2025-12-25'` closed December 24 and left the 25th bookable for any zone west of UTC — see [Booking Features → Exceptions and Time Off](./booking-features.md#exceptions-and-time-off).

## Repeated local times

Recurring and manual shifts start at the first occurrence of an ambiguous local time and end at the last occurrence. In Europe/Warsaw on 31 October 2027, a 02:15–02:45 shift runs from 00:15 to 01:45 UTC. That gives six consecutive 15-minute slots. Keep each slot's absolute timestamp when booking. Display the UTC offset alongside repeated local times so the two 02:15 starts are distinguishable.

## External calendars

Use the business timezone to construct day keys and render timestamps. Guest offers, holds and bookings use the global timezone. For authenticated customers and staff these operations resolve the selected tenant through an access-checked lookup. A supplied reservation tenant takes precedence over the cookie. Keep the same tenant throughout checkout. Authorized resource availability includes its resolved `timeZone`.

## Per-tenant timezones (`multiTenant`)

Set `multiTenant.timezoneField` to the IANA timezone field on your tenant document to resolve scheduling rules for the selected tenant.

```typescript
payloadReserve({
  timezone: 'UTC',                          // global default / fallback
  multiTenant: {
    timezoneField: 'timezone',              // field on the tenant doc (default: 'timezone')
  },
})
```

Resolution precedence is `tenant.<timezoneField> → global timezone → 'UTC'`; a tenant with no (or an invalid) timezone value transparently falls back to the global default. The zone is resolved server-side from the tenant cookie — the client calendar reads it from `GET /api/reserve/effective-timezone`. This is purely additive: plain single-tenant installs (no tenant relationship / no tenant cookie) keep the global zone with no extra DB read.

---

↑ [Back to README](../README.md)
