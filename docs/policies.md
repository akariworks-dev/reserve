# Booking policies

On the 2.0 branch the engine includes
`bookingWindowPolicy` under `@akariworks/reserve/extensions`. For 1.10.0,
install and import from `@akariworks/reserve-booking-window`.

Register the booking window on the server to apply a lead time to every proposed step.

```js
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
const policies = { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 120, maximumAdvanceMinutes: 43200 })] }
```

Pass `policies` to `createReserve` alongside storage. At 09:00 the earliest permitted start is 11:00. Repeat the check at checkout because the clock advances while a visitor chooses a slot.

Use transition policies for changes to existing bookings. See [plugin registration](../packages/integration.md#register-plugins).
