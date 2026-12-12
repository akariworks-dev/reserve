import type { PayloadRequest } from 'payload'

import { APIError } from 'payload'

import type { ExternalBusyInterval, ExternalBusyPolicy, GetExternalBusy } from '../types.js'
import type { ReserveDebug } from '../utilities/reserveDebug.js'

export class CalendarUnavailable extends APIError {
  constructor() {
    super('External calendar is unavailable', 503)
  }
}

/** Shared across all resources and stage windows in one attempt. Deduct
 * only time spent in the integration. SQL and Mongo sessions stay sequential. */
export function calendarBudget(policy?: ExternalBusyPolicy) {
  let remaining = policy?.timeoutMs ?? 5000
  return async (
    resolve: GetExternalBusy,
    args: Parameters<typeof readExternalBusy>[1],
    debug?: ReserveDebug,
  ) => {
    if (remaining < 1) {
      if (policy?.failureMode === 'reject' || args.req.signal?.aborted) {
        throw new CalendarUnavailable()
      }
      return []
    }
    const started = performance.now()
    const exhausted = () => {
      remaining = 0
    }
    try {
      return await readExternalBusy(
        resolve,
        args,
        { ...policy, timeoutMs: Math.ceil(remaining) },
        debug,
        exhausted,
      )
    } finally {
      remaining -= performance.now() - started
    }
  }
}

export async function readExternalBusy(
  resolve: GetExternalBusy,
  {
    end,
    req,
    resourceId,
    start,
  }: { end: Date; req: PayloadRequest; resourceId: number | string; start: Date },
  policy?: ExternalBusyPolicy,
  debug?: ReserveDebug,
  onTimeout?: () => void,
): Promise<ExternalBusyInterval[]> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (req.signal?.aborted) {
    throw new CalendarUnavailable()
  }
  req.signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => {
    onTimeout?.()
    abort()
  }, policy?.timeoutMs ?? 5000)
  try {
    const stopped = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new Error('Calendar read interrupted')),
        { once: true },
      )
    })
    const snapshot = await Promise.race([
      stopped,
      resolve({ end, req, resourceId, signal: controller.signal, start }),
    ])
    if (policy?.maxAgeMs !== undefined) {
      const age = Array.isArray(snapshot) ? NaN : Date.now() - Date.parse(snapshot.syncedAt)
      if (!Number.isFinite(age) || age < 0 || age > policy.maxAgeMs) {
        throw new Error('Calendar snapshot is stale')
      }
    }
    const intervals = Array.isArray(snapshot) ? snapshot : snapshot.intervals
    if (!Array.isArray(intervals)) {
      throw new Error('Invalid calendar response')
    }
    const valid = intervals.filter(
      (iv) =>
        typeof iv?.start === 'string' &&
        typeof iv.end === 'string' &&
        Date.parse(iv.start) < Date.parse(iv.end),
    )
    if (valid.length !== intervals.length && policy?.failureMode === 'reject') {
      throw new Error('Invalid calendar interval')
    }
    return valid
  } catch (err) {
    debug?.dbg('error', { err, resourceId, where: 'getExternalBusy' })
    const reject = policy?.failureMode === 'reject' || req.signal?.aborted
    req.payload?.logger?.warn({
      action: reject ? 'reject' : 'ignore',
      msg: 'reservation-engine: external calendar read failed',
      resourceId,
    })
    if (reject) {
      throw new CalendarUnavailable()
    }
    return []
  } finally {
    clearTimeout(timer)
    req.signal?.removeEventListener('abort', abort)
  }
}
