# Timezones

The meeting starts at 10:30 in London. In Tokyo it’s already evening. Put the time zone on the invitation and save everyone a lengthy discussion about whose fault it was.

## Business timezone

Set `timezone` to the room’s IANA timezone. It decides when a shift starts, which day `date=YYYY-MM-DD` refers to and where full-day bookings begin and end.

```typescript
payloadReserve({
  timezone: 'Europe/London',
})
```

The default is `UTC`. The server uses `Intl` for timezone calculations. Admin components can read the setting from `config.admin.custom.reservationTimezone`.

**Date-only schedule fields are not re-keyed in this zone.** `exceptions[].date`/`endDate` and `manualSlots[].date` name a calendar day; the day is the UTC calendar date of the stored value, which is what both the admin day picker (noon UTC) and a bare `'2025-12-25'` written through the API encode. Before 4.1.1 they were re-keyed in the business zone, so `'2025-12-25'` closed December 24 and left the 25th bookable for any zone west of UTC — see [Booking Features → Exceptions and Time Off](./booking-features.md#exceptions-and-time-off).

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
