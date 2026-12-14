# Booking policies

Register the booking window on the server to apply a lead time to every proposed step.

```js
import { bookingWindow } from '@akariworks/reserve-booking-window'
const plugins = [bookingWindow({ minimumNoticeMinutes: 120, maximumAdvanceMinutes: 43200 })]
```

Pass `plugins` to `createReserve` alongside storage. At 09:00 the earliest permitted start is 11:00. Repeat the check at checkout because the clock advances while a visitor chooses a slot.

Use transition policies for changes to existing bookings. See [plugin registration](../packages/integration.md#register-plugins).
