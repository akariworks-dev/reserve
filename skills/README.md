# payload-reserve Skills

## Installation

```bash
npx skills add wojtowicz-artur/reservation-engine
```

## Included Skills

### payload-reserve

Expert guide for the `@wojtowicz-artur/reservation-engine` Payload CMS 3.x reservation/booking plugin.

**Covers:**

- Plugin configuration and setup
- Collection schemas (Services, Resources, Schedules, Reservations, Customers)
- Customers auth collection (dedicated auth, no admin panel access)
- Resource owner multi-tenancy
- Staff scheduling & auto-provisioning (`staffProvisioning`), time-off / leave management
- Guest (account-less) bookings and cancellation tokens
- Multi-resource bookings and required resource pools
- Capacity / inventory (`quantity`, `capacityMode`)
- Status state machine and hook behavior
- Conflict detection and buffer times
- Booking policies, Local API writes and versioned SDK capabilities
- Stripe payment integration
- Notification hooks
- Scheduled cleanup for stale reservations
- External UI adapters through `@wojtowicz-artur/reservation-engine/api`
- Internationalization (12 bundled admin-UI locales)
- Troubleshooting common issues
