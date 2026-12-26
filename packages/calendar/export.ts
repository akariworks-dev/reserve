import type { Storage } from '@akariworks/reserve/storage'
import { discardResponseBody, PermanentDeliveryError, type ReservePlugin } from '@akariworks/reserve/extensions'
import type { Binding } from './index.js'
import { bearer, readJSON, valid } from './http.js'

export type CalendarExportOptions = {
  name: string
  binding: Pick<Binding, 'scope' | 'bindingId' | 'resource'>
  storage: (scope: string) => Pick<Storage, 'claim'>
  accessToken: () => Promise<string>
  request?: typeof fetch
  timeoutMs?: number
  provider: 'google' | 'microsoft'
  calendarId: string
}

const namespace = 'String {f3520adf-f495-4901-b6c1-144644f67655} Name Reserve'
const ownerKey = namespace + 'Owner'
const stepKey = namespace + 'Step'
type Remote = { id: string; etag: string; step: string; revision: number }

async function digest(...parts: (string | number)[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function segment(value: string) {
  valid(typeof value === 'string' && value.trim() && value !== '.' && value !== '..')
  return encodeURIComponent(value)
}

type RemoteItem = {
  id: string
  etag?: string
  '@odata.etag'?: string
  extendedProperties?: { private?: { reserveStep?: string; reserveOwner?: string } }
  singleValueExtendedProperties?: { id: string; value: string }[]
  attendees?: unknown[]
  recurrence?: unknown
  recurringEventId?: string
  seriesMasterId?: string
}

function remote(item: RemoteItem, google: boolean, owner: string): Remote {
  const metadata = google ? item?.extendedProperties?.private : undefined
  const marker = google ? metadata?.reserveStep : item?.singleValueExtendedProperties
    ?.find((property: { id: string }) => property.id === stepKey)?.value
  valid(typeof marker === 'string')
  const [key, step, revision, ...extra] = marker.split(':')
  valid(key === owner && (!google || metadata?.reserveOwner === owner) &&
    /^[a-f0-9]{64}$/.test(step) && /^\d+$/.test(revision) && Number.isSafeInteger(+revision) && !extra.length)
  const etag = google ? item.etag : item['@odata.etag']
  valid(typeof etag === 'string' && /^(?:W\/)?"[^"\r\n]+"$/.test(etag))
  valid(!item.attendees?.length && !item.recurrence && !item.recurringEventId && !item.seriesMasterId)
  segment(item.id)
  return { id: item.id, etag, step, revision: +revision }
}

// The outbox delivers hints. A delayed hint always reconciles the current claim.
export function calendarExport(options: CalendarExportOptions): ReservePlugin {
  const { name, provider, calendarId, storage, accessToken, request = fetch, timeoutMs = 15000 } = options
  const { scope, bindingId, resource } = options.binding
  for (const id of [scope, bindingId, resource, name]) valid(typeof id === 'string' && id.trim())
  valid(provider === 'google' || provider === 'microsoft')
  valid(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 60000)
  const google = provider === 'google'
  const root = google ? 'https://www.googleapis.com/calendar/v3/calendars/' :
    'https://graph.microsoft.com/v1.0/me/calendars/'
  const base = root + segment(calendarId) + '/events'

  return { name, consumers: [{ name, async deliver(event, context) {
    if (context.scope !== scope || event.status === 'held' || event.status === 'released') return
    if (event.status === 'pending' && event.action !== 'reschedule') return
    const store = storage(scope)
    const claim = await store.claim(event.id)
    valid(claim && claim.id === event.id && claim.revision >= event.revision)
    const owner = await digest(scope, provider, calendarId, bindingId, resource, event.id)
    const desired = new Map<string, { start: string; end: string }>()
    if (claim.status === 'confirmed') {
      for (const line of claim.lines) {
        if (line.resource !== resource) continue
        valid(line.stepId && Date.parse(line.startTime) < Date.parse(line.endTime))
        const step = await digest(owner, line.stepId)
        const previous = desired.get(step)
        valid(!previous || (previous.start === line.startTime && previous.end === line.endTime))
        desired.set(step, { start: line.startTime, end: line.endTime })
      }
    }
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout
    signal.throwIfAborted()
    const token = await bearer(accessToken, signal)

    async function send(url: string, method: string, body?: unknown, etag?: string) {
      signal.throwIfAborted()
      const response = await request(url, {
        method, signal, redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
          ...(etag ? { 'If-Match': etag } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (method === 'GET' && response.status === 200) return readJSON(response)
      void discardResponseBody(response)
      if (method === 'DELETE' && [200, 204, 404, 410].includes(response.status)) return
      if (method === 'POST' && [200, 201].includes(response.status)) return
      if (method === 'PATCH' && [200, 204].includes(response.status)) return
      const message = 'Calendar export HTTP ' + response.status
      if ([400, 405, 422].includes(response.status)) throw new PermanentDeliveryError(message)
      throw new Error(message)
    }

    const query = new URL(base)
    if (google) {
      query.searchParams.set('privateExtendedProperty', 'reserveOwner=' + owner)
      query.searchParams.set('fields', 'nextPageToken,items(id,etag,extendedProperties,attendees,recurrence,recurringEventId)')
    } else {
      query.searchParams.set('$filter', "singleValueExtendedProperties/Any(p:p/id eq '" + ownerKey + "' and p/value eq '" + owner + "')")
      query.searchParams.set('$expand', "singleValueExtendedProperties($filter=id eq '" + stepKey + "')")
      query.searchParams.set('$select', 'id,attendees,recurrence,seriesMasterId')
    }
    const existing = new Map<string, Remote>()
    const seen = new Set<string>()
    let url = query.href
    while (true) {
      valid(!seen.has(url) && seen.size < 100)
      seen.add(url)
      const page = await send(url, 'GET')
      const items = google ? page?.items : page?.value
      valid(!page?.error && Array.isArray(items))
      for (const item of items) {
        const row = remote(item, google, owner)
        valid(row.revision <= claim.revision && !existing.has(row.step))
        existing.set(row.step, row)
      }
      const next = google ? page.nextPageToken : page['@odata.nextLink']
      if (next === undefined) break
      valid(typeof next === 'string' && next.length)
      if (google) {
        query.searchParams.set('pageToken', next)
        url = query.href
      } else {
        valid(next.startsWith(base + '?'))
        url = next
      }
    }
    // Never use a partial listing to infer absence. Check freshness again after I/O.
    valid((await store.claim(event.id))?.revision === claim.revision)
    for (const [step, { start, end }] of desired) {
      const row = existing.get(step)
      existing.delete(step)
      if (row?.revision === claim.revision) continue
      const marker = [owner, step, claim.revision].join(':')
      const key = await digest(step, claim.revision)
      const utc = (time: string) => ({ dateTime: new Date(time).toISOString().slice(0, -1), timeZone: 'UTC' })
      const data = google ? {
        ...(!row ? { id: key } : {}),
        summary: 'Reserved', visibility: 'private', transparency: 'transparent',
        start: { dateTime: start }, end: { dateTime: end },
        extendedProperties: { private: { reserveOwner: owner, reserveStep: marker } },
      } : {
        ...(!row ? { transactionId: key } : {}),
        subject: 'Reserved', sensitivity: 'private', showAs: 'free', isReminderOn: false,
        start: utc(start), end: utc(end),
        singleValueExtendedProperties: [{ id: ownerKey, value: owner }, { id: stepKey, value: marker }],
      }
      await send(row ? base + '/' + segment(row.id) : base, row ? 'PATCH' : 'POST', data, row?.etag)
    }
    for (const row of existing.values())
      await send(base + '/' + segment(row.id), 'DELETE', undefined, row.etag)
  } }] }
}
