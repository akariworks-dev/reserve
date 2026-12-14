import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ReservationError } from '@akariworks/reserve'
import { catalog, clinicFactory, doctors, scope } from './model.js'
import { memoryStorage } from '@akariworks/reserve-testing'

import { date, label, time, timezone } from './dates.js'
import { memorySeries } from './series-memory.js'
import { seriesPage, seriesPicker } from './series-ui.js'

const style = readFileSync(new URL('./clinic.css', import.meta.url), 'utf8')

function inMemory(clock) {
  const storage = memoryStorage(catalog())
  const reserve = clinicFactory(clock)(() => storage)
  const sessions = new Map()
  return {
    reserve,
    series: memorySeries(storage, clock),
    async open(actor, now, create) {
      for (const [key, session] of sessions) if (session.until <= now) sessions.delete(key)
      if (create) sessions.set(actor, { until: now + 1800000, offers: new Map() })
      const offers = sessions.get(actor)?.offers
      if (!offers) return
      return {
        save(batch) {
          for (const [key, plan] of batch) offers.set(key, plan)
          while (offers.size > 256) offers.delete(offers.keys().next().value)
        },
        get: (key) => offers.get(key),
      }
    },
    write: (context, run) => run(reserve.forRequest(context)),
  }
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

function render(title, content, signedIn) {
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · Klinika Parkowa</title><style>${style}</style></head>
    <body><header><strong><span>✚</span> Klinika Parkowa</strong>${signedIn ? `<div class="account"><a href="/">Kalendarz</a><a href="/visits">Moje wizyty</a><a href="/series">Moje serie</a>${button('/logout', 'Wyloguj się')}</div>` : '<div class="account"><a href="/">Kalendarz</a><a href="/series">Moje serie</a></div>'}</header>
    <main><p class="eyebrow">Diagnostyka &nbsp; / &nbsp; Warszawa</p><h1>${title}</h1>
    ${content}</main><footer>Dane przykładowe · Czas lokalny w Warszawie · Sesja trwa 30 minut</footer></body></html>`
}

const button = (action, text) =>
  `<form method="post" action="${action}"><button>${text}</button></form>`
const home = '<a href="/">Wróć do kalendarza</a>'

// Only the server chooses the service combination, scope and identity. The browser
// submits an opaque offer ID. Reloads and retries keep the same command keys.
const actor = (cookie) => createHash('sha256').update(cookie).digest('hex')

export function clinicServer(clock = Date.now, app = inMemory(clock), portal) {
  const handler = async (req, res) => {
    let signedIn = false
    const page = (title, content) => render(title, content, signedIn)
    res.setHeader('Referrer-Policy', 'same-origin')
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
      const url = new URL(req.url, 'http://localhost')
      let offers, principal
      if (portal) {
        const session = await portal.session({ req, res, url, now, app, send, page, redirect })
        if (res.writableEnded) return
        offers = session.offers
        principal = session.principal
        signedIn = true
      } else {
        let cookie = req.headers.cookie?.match(/(?:^|; *)clinic=([a-f0-9-]{36})(?:;|$)/)?.[1]
        offers = cookie && (await app.open(actor(cookie), now, false))
        if (!offers) {
          cookie = randomUUID()
          offers = await app.open(actor(cookie), now, true)
          res.setHeader(
            'Set-Cookie',
            'clinic=' + cookie + '; Path=/; Max-Age=1800; HttpOnly; SameSite=Strict',
          )
        }
        principal = actor(cookie)
      }
      const context = { scope, principal, timezone, offering: 'diagnostics' }
      if (url.pathname === '/series' || url.pathname.startsWith('/series/')) {
        return await seriesPage({
          method: req.method, url, now, offers, page, send, redirect,
          series: app.series(context), api: app.reserve.forRequest(context),
        })
      }
      if (portal && req.method === 'GET' && url.pathname === '/visits') {
        const value = url.searchParams.get('page') ?? '1'
        if (!/^[1-9]\d{0,5}$/.test(value)) return send(400, page('Nieprawidłowa strona', home))
        const number = Number(value)
        const { entries, more } = await portal.visits(
          context,
          app.reserve.forRequest(context),
          (number - 1) * 8,
        )
        const cards = entries
          .map((visit) => {
            const [doctor, exam] = visit.plan.steps
            const start = Date.parse(doctor.startTime)
            const status = visit.status === 'cancelled' ? 'Anulowana' : 'Potwierdzona'
            return `<a class="visit" href="/visit/${visit.id}"><small>${status}</small>
            <b>${label.format(start)} ${date.format(start).slice(0, 4)} · ${time.format(start)} – ${time.format(Date.parse(exam.endTime))}</b>
            Konsultacja i USG · lek. ${doctors[doctor.resourceIds[0]]}</a>`
          })
          .join('')
        return send(
          200,
          page(
            'Moje wizyty',
            `<div class="actions"><a href="/">Umów wizytę</a></div>
          <div class="visits">${cards || '<p>Brak wizyt do wyświetlenia.</p>'}</div>
          <div class="actions">${number > 1 ? `<a href="/visits?page=${number - 1}">Poprzednia strona</a>` : ''}
          ${more ? `<a href="/visits?page=${number + 1}">Następna strona</a>` : ''}</div>`,
          ),
        )
      }
      const [, action, token, revision] = url.pathname.split('/')
      const changing = action === 'change' && token
      if (req.method === 'GET' && (url.pathname === '/' || changing)) {
        const api = app.reserve.forRequest(context)
        const current = changing ? await api.bookings.get({ id: token }) : undefined
        if (current && current.status !== 'confirmed')
          return send(409, page('Nie można zmienić terminu', home))
        const recurring = !current && url.searchParams.get('mode') === 'series'
        const calendar = current ? '/change/' + current.id : '/'
        const dates = days(now)
        const day = dates.find((d) => d.from === url.searchParams.get('day')) ?? dates[0]
        const choices = await api.availability.findPlans({
          projection: 'starts',
          excludeReservationId: current?.id,
          range: { from: day.from, to: day.to },
          limit: 32,
        })
        const nav = dates
          .map(
            (d) =>
              `<a href="${calendar}?day=${d.from}${recurring ? '&amp;mode=series' : ''}" ${d === day ? 'aria-current="date"' : ''}>${d.label}</a>`,
          )
          .join('')
        const batch = []
        const slots = choices
          .map(({ plan }) => {
            const [visit, scan] = plan.steps
            if (current && visit.startTime === current.plan.steps[0].startTime) return ''
            const key = randomUUID()
            if (recurring) {
              batch.push([key, { template: plan }])
              return `<button name="slot" value="${key}"><b>${time.format(Date.parse(visit.startTime))} – ${time.format(Date.parse(scan.endTime))}</b>
                <small>lek. ${doctors[visit.resourceIds[0]]}</small>Sprawdź serię →</button>`
            }
            // The chosen visit and revision are part of the server-side offer.
            batch.push([key, current ? { id: current.id, revision: current.revision, plan } : plan])
            return button(
              (current ? '/move/' : '/book/') + key,
              `<b>${time.format(Date.parse(visit.startTime))} – ${time.format(Date.parse(scan.endTime))}</b>
            <small>lek. ${doctors[visit.resourceIds[0]]}</small>${current ? 'Przenieś tutaj' : 'Rezerwuj'} →`,
            )
          })
          .join('')
        await offers.save(batch)
        return send(
          200,
          page(
            current ? 'Zmień termin wizyty' : 'Konsultacja i badanie USG',
            `${current ? `<p>Wybierz nowy termin konsultacji i USG. Dotychczasowy termin pozostaje zarezerwowany do czasu zmiany.</p>
              <a href="/visit/${current.id}">Zachowaj obecny termin</a>` : `
              <p>30 min z lekarzem i 30 min w pracowni USG.</p>
              <div class="modes" aria-label="Rodzaj rezerwacji">
                <a href="/?day=${day.from}" ${!recurring ? 'aria-current="page"' : ''}>Jedna wizyta</a>
                <a href="/?mode=series&amp;day=${day.from}" ${recurring ? 'aria-current="page"' : ''}>Seria wizyt</a>
              </div>`}
            <nav aria-label="Wybierz dzień">${nav}</nav>
            ${recurring ? seriesPicker(slots) : `<section>${slots || '<p>Brak terminów w wybranym dniu.</p>'}</section>`}`,
          ),
        )
      }
      if (req.method === 'POST' && action === 'move' && token) {
        const move = await offers.get(token)
        if (!move?.plan) return send(404, page('Oferta wygasła', home))
        const receipt = await app.write(context, (api) =>
          api.bookings.reschedule({ ...move, key: 'move-' + token }),
        )
        return redirect('/visit/' + receipt.id)
      }
      if (req.method === 'POST' && action === 'book' && token) {
        const plan = await offers.get(token)
        if (!plan?.steps) return send(404, page('Oferta wygasła', home))
        const receipt = await app.write(context, async (api) => {
          const held = await api.holds.create({ plan, key: 'hold-' + token })
          const visit = await api.holds.convert({
            id: held.id,
            revision: held.revision,
            key: 'buy-' + token,
          })
          return api.bookings.confirm({
            id: visit.id,
            revision: visit.revision,
            key: 'confirm-' + token,
          })
        })
        return redirect('/visit/' + receipt.id)
      }
      if (req.method === 'POST' && action === 'cancel' && token) {
        const receipt = await app.write(context, async (api) => {
          const visit = await api.bookings.get({ id: token })
          if (visit.status !== 'confirmed') return visit
          // Pre-1.1 forms had no revision and only ever displayed revision 3.
          if ((revision ?? '3') !== String(visit.revision))
            throw new ReservationError('stale_revision', 409)
          return api.bookings.cancel({
            id: visit.id,
            revision: visit.revision,
            key: 'cancel-' + visit.id,
          })
        })
        return redirect('/visit/' + receipt.id)
      }
      if (req.method === 'GET' && action === 'visit' && token) {
        const visit = await app.reserve.forRequest(context).bookings.get({ id: token })
        if (!['confirmed', 'cancelled'].includes(visit.status)) return send(404, page('Nie znaleziono wizyty', home))
        const [doctor, exam] = visit.plan.steps
        const cancelled = visit.status === 'cancelled'
        return send(
          200,
          page(
            cancelled ? 'Rezerwacja anulowana' : 'Rezerwacja potwierdzona',
            `<article><h2>${label.format(Date.parse(doctor.startTime))}</h2>
          <p>${time.format(Date.parse(doctor.startTime))} · Konsultacja · lek. ${doctors[doctor.resourceIds[0]]}</p>
          <p>${time.format(Date.parse(exam.startTime))} · Badanie USG · Pracownia 1</p>
          ${
            cancelled
              ? ''
              : `<div class="actions"><a href="/change/${visit.id}">Zmień termin</a>
          ${button('/cancel/' + visit.id + '/' + visit.revision, 'Anuluj rezerwację')}</div>`
          }</article>${home}`,
          ),
        )
      }
      return send(404, page('Oferta wygasła', home))
    } catch (error) {
      if (error instanceof ReservationError && error.code === 'stale_revision')
        return send(409, page('Wizyta została już zmieniona', home))
      if (error instanceof ReservationError)
        return send(error.status, page('Termin niedostępny', home))
      console.error('Clinic request failed')
      return send(500, page('Nie udało się dokończyć operacji', home))
    }
  }
  return portal ? createSecureServer(portal.tls, handler) : createServer(handler)
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 4300)
  clinicServer().listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port))
}
