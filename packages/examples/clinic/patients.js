import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const digest = (value) => createHash('sha256').update(value).digest('hex')
const cookieName = '__Host-clinic'
const cookieFlags = '; Path=/; Secure; HttpOnly; SameSite=Strict'

export async function provisionPatients(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS clinic.patients (
      id uuid PRIMARY KEY, digest text UNIQUE NOT NULL
    );
    ALTER TABLE clinic.sessions ADD COLUMN IF NOT EXISTS patient uuid
      REFERENCES clinic.patients(id) ON DELETE CASCADE;
    CREATE INDEX IF NOT EXISTS patient_visits ON clinic.orders(actor, status DESC, visit);
  `)
}

// Provision offline. The random key is a reusable credential for one synthetic account.
export async function newPatient(pool) {
  const key = randomBytes(32).toString('base64url')
  await pool.query('INSERT INTO clinic.patients(id,digest) VALUES($1,$2)', [
    randomUUID(),
    digest(key),
  ])
  return key
}

export function patientTLS(env) {
  const { RESERVE_CLINIC_TLS_CERT: cert, RESERVE_CLINIC_TLS_KEY: key } = env
  if (!cert || !key)
    throw Error('Set RESERVE_CLINIC_TLS_CERT and RESERVE_CLINIC_TLS_KEY for patient HTTPS')
  return { cert: readFileSync(cert), key: readFileSync(key), minVersion: 'TLSv1.2' }
}

const form = `<article class="login">
  <h2>Panel pacjenta</h2>
  <p>Wpisz klucz konta testowego, aby zobaczyć swoje wizyty lub wybrać nowy termin.</p>
  <form method="post" action="/login">
    <label for="key">Klucz dostępu</label>
    <input id="key" name="key" type="password" autocomplete="current-password" maxlength="43" required>
    <button>Zaloguj się</button>
  </form>
  <small>Demo · Używaj wyłącznie klucza wygenerowanego dla tego przykładu.</small>
</article>`

async function readKey(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return
  let body = ''
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (body.length + chunk.length > 256) {
      req.resume()
      return
    }
    body += chunk.toString('latin1')
  }
  const keys = new URLSearchParams(body).getAll('key')
  if (keys.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(keys[0])) return keys[0]
}

export function patientPortal(pool, tls) {
  if (!tls?.key || !tls.cert) throw Error('Patient portal needs HTTPS')
  return {
    tls,
    async session({ req, res, url, now, app, send, page, redirect }) {
      const host = '127.0.0.1:' + req.socket.localPort
      if (
        !req.socket.encrypted ||
        req.headers.host !== host ||
        (req.method === 'POST' && req.headers.origin !== 'https://' + host)
      ) {
        return send(403, page('Niedozwolone żądanie', ''))
      }
      const token = req.headers.cookie?.match(/(?:^|; *)__Host-clinic=([a-f0-9-]{36})(?:;|$)/)?.[1]
      // Distinct from guest session hashes, even for the same cookie value.
      const sessionId = token && digest('patient-session:' + token)
      const forget = async () => {
        if (sessionId) await pool.query('DELETE FROM clinic.sessions WHERE actor=$1', [sessionId])
      }
      if (req.method === 'POST' && url.pathname === '/logout') {
        await forget()
        res.setHeader('Set-Cookie', cookieName + '=; Max-Age=0' + cookieFlags)
        return redirect('/login')
      }
      if (url.pathname === '/login' && req.method === 'POST') {
        const key = await readKey(req)
        const next = randomUUID()
        const created =
          key &&
          (await pool.query(
            `INSERT INTO clinic.sessions(actor,expires,patient)
           SELECT $1,$2,id FROM clinic.patients WHERE digest=$3`,
            [digest('patient-session:' + next), now + 1800000, digest(key)],
          ))
        if (!created?.rowCount) return send(401, page('Nieprawidłowy klucz', form))
        await forget()
        await pool.query('DELETE FROM clinic.sessions WHERE expires <= $1', [now])
        res.setHeader('Set-Cookie', cookieName + '=' + next + '; Max-Age=1800' + cookieFlags)
        return redirect('/visits')
      }
      const offers = sessionId && (await app.open(sessionId, now, false, true))
      if (!offers?.patient) {
        if (req.method !== 'GET') return send(401, page('Zaloguj się ponownie', form))
        if (url.pathname !== '/login') return redirect('/login')
        return send(200, page('Zaloguj się', form))
      }
      if (url.pathname === '/login') return redirect('/visits')
      return { offers, principal: 'patient-' + offers.patient }
    },
    async visits(context, api, offset) {
      const { rows } = await pool.query(
        'SELECT visit FROM clinic.orders WHERE actor=$1 ORDER BY status DESC, visit LIMIT 9 OFFSET $2',
        [context.principal, offset],
      )
      // Recheck ownership in the engine before rendering each visit.
      const entries = await Promise.all(
        rows.slice(0, 8).map(({ visit }) => api.bookings.get({ id: visit })),
      )
      return { entries, more: rows.length > 8 }
    },
  }
}
