import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createReserve, ReservationError } from '@reserve/engine'
import { bookingWindow } from '@reserve/plugin-booking-window'
import { memoryStorage } from '@reserve/testing'

const timezone = 'Europe/Warsaw'
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone })
const label = new Intl.DateTimeFormat('pl-PL', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: timezone,
})
const time = new Intl.DateTimeFormat('pl-PL', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: timezone,
})
const style = readFileSync(new URL('./clinic.css', import.meta.url), 'utf8')
const doctors = { anna: 'Anna Nowak', jan: 'Jan Lis' }
const workingDays = ['mon', 'tue', 'wed', 'thu', 'fri']

function staff(id, startTime, endTime) {
  return {
    id,
    capacityMode: 'per-reservation',
    quantity: 1,
    schedules: [
      {
        scheduleType: 'recurring',
        recurringSlots: workingDays.map((day) => ({ day, startTime, endTime })),
      },
    ],
  }
}

function clinic(clock) {
  const storage = memoryStorage({
    services: [
      { id: 'consultation', durationType: 'fixed', duration: 30, requiredResources: ['office'] },
      {
        id: 'scan',
        durationType: 'fixed',
        duration: 30,
        requiredResources: ['scanner'],
        bufferTimeAfter: 10,
      },
    ],
    resources: [
      staff('anna', '09:00', '13:00'),
      staff('jan', '13:00', '17:00'),
      staff('technician', '09:30', '17:30'),
      ...['office', 'scanner'].map((id) => ({
        id,
        quantity: 1,
        schedules: [],
        scheduleMode: 'capacity-only',
        capacityMode: 'per-reservation',
      })),
    ],
  })
  return createReserve({
    storage: () => storage,
    clock,
    rules: { slotStepMinutes: 30 },
    definitions: [
      {
        id: 'diagnostics',
        version: 1,
        maxTotalDurationMinutes: 60,
        steps: [
          { key: 'visit', serviceId: 'consultation', resources: { anyOf: Object.keys(doctors) } },
          {
            key: 'exam',
            serviceId: 'scan',
            resources: { allOf: ['technician'] },
            after: 'visit',
            maxGapMinutes: 0,
          },
        ],
      },
    ],
    plugins: [bookingWindow({ minimumNoticeMinutes: 60 })],
  })
}

function days(now) {
  const cursor = new Date(date.format(now) + 'T12:00Z')
  const result = []
  while (result.length < 5) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    if ([0, 6].includes(cursor.getUTCDay())) continue
    const from = date.format(cursor)
    result.push({ from, to: date.format(cursor.getTime() + 86400000), label: label.format(cursor) })
  }
  return result
}

function page(title, content) {
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · Klinika Parkowa</title><style>${style}</style></head>
    <body><header><strong><span>✚</span> Klinika Parkowa</strong><small>Rezerwacje · Demo</small></header>
    <main><p class="eyebrow">Diagnostyka &nbsp; / &nbsp; Warszawa</p><h1>${title}</h1>
    ${content}</main><footer>Dane przykładowe · Czas lokalny w Warszawie · Sesja trwa 30 minut</footer></body></html>`
}

const button = (action, text) =>
  `<form method="post" action="${action}"><button>${text}</button></form>`
const home = '<a href="/">Wróć do kalendarza</a>'

// Only the server chooses the service combination, scope and identity. The browser
// submits an opaque offer ID. Reloads and retries keep the same command keys.
export function clinicServer(clock = Date.now) {
  const reserve = clinic(clock)
  const sessions = new Map()
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    )
    const send = (status, html) =>
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
    const redirect = (location) => res.writeHead(303, { Location: location }).end()
    try {
      const now = clock()
      for (const [key, session] of sessions) if (session.until <= now) sessions.delete(key)
      const cookie = req.headers.cookie?.match(/(?:^|; *)clinic=([a-f0-9-]+)/)?.[1]
      const principal = sessions.has(cookie) ? cookie : randomUUID()
      if (!sessions.has(principal)) {
        sessions.set(principal, { until: now + 1800000, offers: new Map() })
        res.setHeader(
          'Set-Cookie',
          'clinic=' + principal + '; Path=/; Max-Age=1800; HttpOnly; SameSite=Strict',
        )
      }
      const { offers } = sessions.get(principal)
      const api = reserve.forRequest({
        scope: 'clinic',
        principal,
        timezone,
        offering: 'diagnostics',
      })
      const url = new URL(req.url, 'http://localhost')
      const [, action, token] = url.pathname.split('/')
      if (req.method === 'GET' && url.pathname === '/') {
        const dates = days(now)
        const day = dates.find((d) => d.from === url.searchParams.get('day')) ?? dates[0]
        const choices = await api.availability.findPlans({
          range: { from: day.from, to: day.to },
          limit: 32,
        })
        const nav = dates
          .map(
            (d) =>
              `<a href="/?day=${d.from}" ${d === day ? 'aria-current="date"' : ''}>${d.label}</a>`,
          )
          .join('')
        const slots = choices
          .map(({ plan }) => {
            const key = randomUUID()
            if (offers.size >= 256) offers.delete(offers.keys().next().value)
            offers.set(key, plan)
            const [visit, scan] = plan.steps
            return button(
              '/book/' + key,
              `<b>${time.format(Date.parse(visit.startTime))} – ${time.format(Date.parse(scan.endTime))}</b>
            <small>lek. ${doctors[visit.resourceIds[0]]}</small>Rezerwuj →`,
            )
          })
          .join('')
        return send(
          200,
          page(
            'Konsultacja i badanie USG',
            `<p>30 min z lekarzem i 30 min w pracowni USG. Wybierz godzinę, aby zarezerwować obie wizyty.</p>
          <nav aria-label="Wybierz dzień">${nav}</nav><section>${slots || '<p>Brak terminów w wybranym dniu.</p>'}</section>`,
          ),
        )
      }
      if (req.method === 'POST' && action === 'book' && offers.has(token)) {
        const held = await api.holds.create({ plan: offers.get(token), key: 'hold-' + token })
        const visit = await api.holds.convert({
          id: held.id,
          revision: held.revision,
          key: 'buy-' + token,
        })
        await api.bookings.confirm({
          id: visit.id,
          revision: visit.revision,
          key: 'confirm-' + token,
        })
        return redirect('/visit/' + visit.id)
      }
      if (req.method === 'POST' && action === 'cancel' && token) {
        const visit = await api.bookings.get({ id: token })
        if (visit.status === 'confirmed')
          await api.bookings.cancel({
            id: visit.id,
            revision: visit.revision,
            key: 'cancel-' + visit.id,
          })
        return redirect('/visit/' + visit.id)
      }
      if (req.method === 'GET' && action === 'visit' && token) {
        const visit = await api.bookings.get({ id: token })
        const [doctor, exam] = visit.plan.steps
        const cancelled = visit.status === 'cancelled'
        return send(
          200,
          page(
            cancelled ? 'Rezerwacja anulowana' : 'Rezerwacja potwierdzona',
            `<article><h2>${label.format(Date.parse(doctor.startTime))}</h2>
          <p>${time.format(Date.parse(doctor.startTime))} · Konsultacja · lek. ${doctors[doctor.resourceIds[0]]}</p>
          <p>${time.format(Date.parse(exam.startTime))} · Badanie USG · Pracownia 1</p>
          ${cancelled ? '' : button('/cancel/' + visit.id, 'Anuluj rezerwację')}</article>${home}`,
          ),
        )
      }
      return send(404, page('Oferta wygasła', home))
    } catch (error) {
      if (error instanceof ReservationError)
        return send(error.status, page('Termin niedostępny', home))
      console.error(error)
      return send(500, page('Nie udało się dokończyć operacji', home))
    }
  })
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 4300)
  clinicServer().listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port))
}
