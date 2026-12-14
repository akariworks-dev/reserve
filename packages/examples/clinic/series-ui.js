import { randomUUID } from 'node:crypto'
import { ReservationError, requireThat } from '@akariworks/reserve-contracts'
import { combineDayKeyAndTime, isValidDayKey } from '@akariworks/reserve/series-support'
import { ReserveApiError } from '@akariworks/reserve-sdk/series'
import { date, label, time, timezone } from './dates.js'
import { doctors } from './model.js'

const newSeries = '<a href="/?mode=series">Wybierz pierwszy termin</a>'
const cadence = { 1: 'Co tydzień', 2: 'Co 2 tygodnie', 4: 'Co 4 tygodnie' }
const stamp = (value) => {
  const ms = Date.parse(value)
  return `${label.format(ms)} ${date.format(ms).slice(0, 4)} · ${time.format(ms)}`
}
const start = (row) => row.booking.plan.steps[0].startTime
const list = (rows) => `<ol class="timeline">${rows.join('')}</ol>`
const row = (index, title, note, extra = '') =>
  `<li><div><small>Wizyta ${index + 1}</small><b>${title}</b></div>${note}${extra}</li>`
const badge = (text, warn = false) => `<em class="${warn ? 'warn' : ''}">${text}</em>`

export function seriesPicker(slots) {
  return `<form action="/series/preview" method="get">
    <div class="settings">
      <label>Liczba wizyt<select name="count">${Array.from(
        { length: 11 },
        (_, i) => `<option ${i === 2 ? 'selected' : ''}>${i + 2}</option>`,
      ).join('')}</select></label>
      <label>Powtarzanie<select name="interval">${Object.entries(cadence)
        .map(([n, text]) => `<option value="${n}">${text}</option>`)
        .join('')}</select></label>
      <p>Wybierz godzinę pierwszej wizyty. Sprawdzimy wszystkie terminy u tego samego lekarza.</p>
    </div><section>${slots || '<p>Brak terminów w wybranym dniu.</p>'}</section></form>`
}

function hours(doctor, current) {
  const first = doctor === 'anna' ? 9 : 13
  const times = Array.from(
    { length: 8 },
    (_, i) => String(first + Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00'),
  )
  return `<label>Godzina<select name="time">${times
    .map((t) => `<option ${t === current ? 'selected' : ''}>${t}</option>`)
    .join('')}</select></label>`
}

function detail(view, now) {
  const path = '/series/' + view.seriesId
  const active = (item) =>
    ['pending', 'confirmed'].includes(item.booking.status) && Date.parse(start(item)) > now
  const eligible = view.occurrences.filter((item) => active(item) && !item.exception)
  const doctor = view.occurrences[0].booking.plan.steps[0].resourceIds[0]
  const cards = view.occurrences.map((item) => {
    const { index, booking, exception } = item
    const ms = Date.parse(start(item))
    const status = {
      cancelled: 'Anulowana',
      expired: 'Wygasła',
      pending: 'Oczekuje',
      confirmed: 'Potwierdzona',
    }
    const note = active(item) && exception ? 'Termin indywidualny' : status[booking.status]
    const controls = active(item)
      ? `<details><summary>Zmień wizytę</summary>
      <form class="settings" action="${path}">
        <input type="hidden" name="index" value="${index}">
        <label>Data<input type="date" name="day" min="${date.format(now)}" value="${date.format(ms)}" required></label>
        ${hours(doctor, time.format(ms))}
        <button name="op" value="singleMove">Sprawdź termin</button>
        <button class="danger" name="op" value="singleCancel" formnovalidate>Anuluj wizytę</button>
      </form></details>`
      : ''
    return row(index, stamp(start(item)), badge(note, booking.status === 'cancelled'), controls)
  })
  const bulk = eligible.length
    ? `<h2>Zmień serię</h2>
    <p>Zmiany obejmą przyszłe wizyty. Pominiemy terminy indywidualne i anulowane.</p>
    <form class="settings" action="${path}">
      <label>Zakres<select name="from">${eligible
        .map(
          (item, i) =>
            `<option value="${item.index}">${i ? 'Od wizyty ' + (item.index + 1) : 'Wszystkie przyszłe'}</option>`,
        )
        .join('')}</select></label>
      ${hours(doctor, time.format(Date.parse(start(eligible[0]))))}
      <button name="op" value="move">Sprawdź zmianę godziny</button>
      <button class="danger" name="op" value="cancel">Anuluj wybrane wizyty</button>
    </form>`
    : ''
  return `<p>Konsultacja i USG · lek. ${doctors[doctor]} · ${cadence[view.rule.interval]}</p>
    <p>Oczekujące wizyty zajmują terminy w kalendarzu. Wersja demonstracyjna nie obsługuje ich potwierdzania.</p>${list(cards)}${bulk}
    <a href="/series">Wszystkie serie</a>`
}

export async function seriesPage({ method, url, now, offers, page, send, redirect, series, api }) {
  const params = url.searchParams
  let back = newSeries
  const show = (title, body, status = 200) => send(status, page(title, body))
  async function review(title, content, operation, input, text) {
    const key = randomUUID()
    await offers.save([[key, { seriesCommand: { operation, input: { ...input, key } } }]])
    return show(
      title,
      `${content}<div class="settings"><form method="post" action="/series/apply/${key}">
      <button class="${operation === 'cancel' || input.action === 'cancel' ? 'danger' : ''}">${text}</button>
      </form>${back}</div>`,
    )
  }
  try {
    if (method === 'POST') {
      const match = url.pathname.match(/^\/series\/apply\/([a-f0-9-]{36})$/)
      const offer = match && (await offers.get(match[1]))
      if (!offer?.seriesCommand) return show('Oferta wygasła', back, 404)
      const { operation, input } = offer.seriesCommand
      if (input.seriesId) back = `<a href="/series/${input.seriesId}">Odśwież serię</a>`
      const result = await series.run(operation, input)
      return redirect('/series/' + result.seriesId)
    }
    if (method !== 'GET') return show('Nieobsługiwana metoda', back, 405)
    if (url.pathname === '/series') {
      const entries = await series.list()
      const links = entries
        .map(
          ({ seriesId, rule }) => `<a class="visit" href="/series/${seriesId}">
        <small>${cadence[rule.interval]} · Liczba wizyt: ${rule.count}</small>
        <b>Konsultacja i USG</b>Pierwotny termin: ${rule.first} · ${rule.time}</a>`,
        )
        .join('')
      return show(
        'Moje serie',
        `<div class="actions">${newSeries}</div>
        <div class="visits">${links || '<p>Nie masz jeszcze serii wizyt.</p>'}</div>`,
      )
    }
    if (url.pathname === '/series/preview') {
      const count = Number(params.get('count'))
      const interval = Number(params.get('interval'))
      requireThat(
        Number.isInteger(count) && count >= 2 && count <= 12 && [1, 2, 4].includes(interval),
      )
      const slot = params.get('slot')
      const offer = slot && (await offers.get(slot))
      if (!offer?.template) return show('Oferta wygasła', back, 404)
      const plan = offer.template
      const first = Date.parse(plan.steps[0].startTime)
      const rule = {
        first: date.format(first),
        time: time.format(first),
        frequency: 'weekly',
        timeZone: timezone,
        count,
        interval,
      }
      const input = { rule, plan }
      const preview = await series.run('preview', input)
      const doctor = doctors[plan.steps[0].resourceIds[0]]
      const content =
        `<p>${cadence[interval]} · lek. ${doctor} · Konsultacja i USG (60 min)</p>` +
        list(
          preview.occurrences.map((item) =>
            row(
              item.index,
              stamp(item.startTime),
              badge(item.available ? 'Dostępny' : 'Niedostępny', !item.available),
            ),
          ),
        )
      if (!preview.available) return show('Nie wszystkie terminy są dostępne', content + back)
      return await review('Podgląd serii', content, 'create', input, 'Zarezerwuj serię')
    }

    const seriesId = url.pathname.match(/^\/series\/([a-f0-9-]{36})$/)?.[1]
    requireThat(seriesId, 'not_found', 404)
    const view = await series.run('get', { seriesId })
    const op = params.get('op')
    if (!op) return show('Twoja seria wizyt', detail(view, now))
    back = `<a href="/series/${seriesId}">Wróć do serii</a>`
    const hour = params.get('time')
    const find = (index) => view.occurrences.find((item) => item.index === index)
    if (op === 'singleMove' || op === 'singleCancel') {
      const item = find(Number(params.get('index')))
      requireThat(
        params.has('index') &&
          item &&
          Date.parse(start(item)) > now &&
          ['pending', 'confirmed'].includes(item.booking.status),
      )
      const input = {
        seriesId,
        index: item.index,
        revision: view.revision,
        bookingRevision: item.booking.revision,
        action: op === 'singleMove' ? 'reschedule' : 'cancel',
      }
      let content = `<p>${stamp(start(item))} · Konsultacja i USG</p>`
      if (op === 'singleMove') {
        const day = params.get('day')
        requireThat(isValidDayKey(day) && /^(09|1[0-6]):(00|30)$/.test(hour))
        input.startTime = combineDayKeyAndTime(day, hour, timezone).toISOString()
        if (input.startTime === start(item)) return show('Wybierz inny termin', back)
        await api.bookings.previewReschedule({
          id: item.booking.id,
          revision: item.booking.revision,
          startTime: input.startTime,
        })
        content += `<p>Nowy termin · ${stamp(input.startTime)}</p>`
      }
      return await review(
        op === 'singleMove' ? 'Przenieść wizytę?' : 'Anulować wizytę?',
        content,
        'changeOccurrence',
        input,
        op === 'singleMove' ? 'Przenieś wizytę' : 'Potwierdź anulowanie',
      )
    }
    const fromIndex = Number(params.get('from'))
    requireThat(params.has('from') && find(fromIndex) && ['move', 'cancel'].includes(op))
    const move = op === 'move'
    const result = move
      ? await series.run('previewMove', { seriesId, fromIndex, shift: { time: hour } })
      : await series.run('previewCancellation', { seriesId, fromIndex })
    if (!result.command.targets.length) return show('Brak wizyt do zmiany', back)
    const content = list(
      result.command.targets.map((target) => {
        const date = stamp(start(find(target.index)))
        const conflict =
          move && !result.occurrences.find((item) => item.index === target.index).available
        return row(
          target.index,
          date,
          badge(move ? (conflict ? 'Niedostępny' : '→ ' + hour) : 'Do anulowania', conflict),
        )
      }),
    )
    if (move && !result.available) return show('Nie wszystkie terminy są dostępne', content + back)
    return await review(
      move ? 'Przenieść wybrane wizyty?' : 'Anulować wybrane wizyty?',
      content,
      move ? 'reschedule' : 'cancel',
      result.command,
      move ? 'Przenieś wizyty' : 'Potwierdź anulowanie',
    )
  } catch (error) {
    if (!(error instanceof ReservationError || error instanceof ReserveApiError)) throw error
    const title =
      error.code === 'stale_revision'
        ? 'Seria została już zmieniona'
        : error.status === 404
          ? 'Nie znaleziono serii'
          : error.status === 400
            ? 'Sprawdź wybrane dane'
            : 'Nie można zarezerwować terminu'
    const visit = Number.isInteger(error.occurrence)
      ? `Problem dotyczy wizyty nr ${error.occurrence + 1}. `
      : ''
    return show(title, `<p>${visit}Nie zapisano zmian.</p>${back}`, error.status)
  }
}
