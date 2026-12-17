import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkClinic } from '../examples/clinic/operations.js'
import {
  newPatient,
  patientPortal,
  patientTLS,
  provisionPatients,
} from '../examples/clinic/patients.js'
import { postgresClinic } from '../examples/clinic/postgres.js'
import { clinicServer } from '../examples/clinic/server.js'
import { clinicClock, offer } from './clinic-http.js'

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'clinic-tls-'))
  const key = join(dir, 'key.pem')
  const cert = join(dir, 'cert.pem')
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    )
    return patientTLS({ RESERVE_CLINIC_TLS_KEY: key, RESERVE_CLINIC_TLS_CERT: cert })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function client(port, ca) {
  const origin = 'https://127.0.0.1:' + port
  return (path, cookie, body, from = origin) =>
    new Promise((resolve, reject) => {
      const headers = cookie ? { cookie } : {}
      if (body !== undefined)
        Object.assign(headers, {
          origin: from,
          'Content-Type': 'application/x-www-form-urlencoded',
        })
      const req = request(
        origin + path,
        { ca, headers, method: body === undefined ? 'GET' : 'POST' },
        (res) => {
          let html = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => {
            html += chunk
          })
          res.on('error', reject)
          res.on('end', () =>
            resolve({
              html,
              status: res.statusCode,
              location: res.headers.location,
              cookie: res.headers['set-cookie']?.[0],
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(body)
    })
}

// Issue the account before pg_dump, then log in against the restored database.
export async function preparePatients(source) {
  await assert.rejects(checkClinic(source, true))
  await provisionPatients(source)
  await provisionPatients(source)
  const key = await newPatient(source)
  return async (pool, { checkClinic: check = checkClinic, postgresClinic: open = postgresClinic,
    clinicServer: serve = clinicServer, patientPortal: portal = patientPortal } = {}) => {
    await check(pool, true)
    let now = clinicClock()
    const clock = () => now
    const tls = certificate()
    const server = serve(clock, open(pool, clock), portal(pool, tls))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const ask = client(server.address().port, tls.cert)
      const login = async (value, previous) => {
        const result = await ask('/login', previous, 'key=' + value)
        assert.equal(result.location, '/visits')
        assert.match(
          result.cookie,
          /^__Host-clinic=[\da-f-]{36}; Max-Age=1800; Path=\/; Secure; HttpOnly; SameSite=Strict$/,
        )
        return result.cookie.split(';')[0]
      }
      assert.equal((await ask('/')).location, '/login')
      const form = await ask('/login')
      assert.match(form.html, /Klucz dostępu/)
      assert.equal(form.cookie, undefined)
      assert.equal((await ask('/login', null, 'key=' + key, 'https://example.invalid')).status, 403)
      assert.equal((await ask('/login', null, 'key=' + 'z'.repeat(43))).status, 401)
      assert.equal((await ask('/login', null, 'key=' + 'z'.repeat(512))).status, 401)
      const owner = await login(key)
      const other = await login(await newPatient(pool))
      const choice = offer((await ask('/', owner)).html, '12:00')
      assert.equal((await ask(choice, other, '')).status, 404)
      assert.equal((await ask(choice, owner, '', 'null')).status, 403)
      const { location } = await ask(choice, owner, '')
      assert.match(location, /^\/visit\//)
      assert.equal((await ask(location, other)).status, 404)
      assert.match((await ask('/visits', other)).html, /Brak wizyt/)
      const mine = await ask('/visits', owner)
      assert.ok(mine.html.includes(location))
      assert.equal((await ask('/visits?page=0', owner)).status, 400)
      const stored = await pool.query(
        'SELECT p.*,s.actor FROM clinic.patients p JOIN clinic.sessions s ON s.patient=p.id',
      )
      assert.equal(stored.rowCount, 2)
      for (const value of [key, owner.split('=')[1]]) {
        assert.ok(!JSON.stringify(stored.rows).includes(value))
        assert.ok(!mine.html.includes(value))
      }
      const calendar = await ask('/?mode=series', owner)
      const slot = calendar.html.match(/name="slot" value="([^"]+)"><b>15:00/)[1]
      const preview = await ask('/series/preview?count=2&interval=2&slot=' + slot, owner)
      const apply = preview.html.match(/action="(\/series\/apply\/[^"]+)"/)[1]
      const series = (await ask(apply, owner, '')).location
      assert.match(series, /^\/series\/[a-f0-9-]{36}$/)
      assert.equal((await ask(series, other)).status, 404)
      assert.ok(!(await ask('/series', other)).html.includes(series))
      assert.match((await ask('/logout', owner, '')).cookie, /Max-Age=0/)
      assert.equal((await ask(location, owner)).location, '/login')
      const fresh = await login(key)
      assert.ok((await ask('/series', fresh)).html.includes(series))
      assert.match((await ask(series, fresh)).html, /Co 2 tygodnie/)
      assert.equal((await ask(apply, fresh, '')).status, 404)
      assert.equal((await ask(choice, fresh, '')).status, 404)
      assert.match((await ask(location, fresh)).html, /Rezerwacja potwierdzona/)
      const rotated = await login(key, fresh)
      assert.equal((await ask(location, fresh)).location, '/login')
      now += 1800000
      assert.equal((await ask(location, rotated)).location, '/login')
      assert.equal((await ask(choice, rotated, '')).status, 401)
      const again = await login(key)
      const visit = await ask(location, again)
      const cancel = visit.html.match(/action="(\/cancel\/[^"]+)"/)[1]
      assert.equal((await ask(cancel, again, '')).location, location)
      assert.match((await ask('/visits', again)).html, /Anulowana/)
      console.log('Verified patient login, visit ownership, logout and session expiry over HTTPS.')
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }
}
