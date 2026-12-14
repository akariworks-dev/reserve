# Booking playground

Try [six browser scenarios](../website/README.md#booking-demo) with a meeting room, workshop seats, buffers, shared staff, minimum notice and daylight saving time. Holds and bookings in the playground disappear on reload.

## Clinic

From the repository root, run `npm run setup` followed by `npm run demo:clinic`. Open the [patient portal](http://127.0.0.1:4300) in two sessions. Select the same visit in both. Commit the first booking, then refresh the second and compare the remaining options.

Move both steps together and check that the original resources become available. For persistent sessions use the [PostgreSQL clinic](../packages/README.md#clinic-with-postgresql).
