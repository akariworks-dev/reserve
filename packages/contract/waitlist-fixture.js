import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'
import { createWaitlistHandler } from '@akariworks/reserve-waitlist'

export const window = { serviceId: 'visit', resourceIds: ['staff1', 'staff0'],
  from: '2032-01-05T09:00Z', to: '2032-01-05T11:00Z' }

export function clientFor(owner) {
  const handle = createWaitlistHandler({ resolveOwner: () => owner })
  return createWaitlistClient({ baseURL: 'https://clinic.test/api', fetch: (url, init) => handle(new Request(url, init)) })
}
