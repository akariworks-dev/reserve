// One pre-existing PaymentIntent per isolated checkout. No sockets or credentials.
export function simulator(overrides = {}) {
  const intent = {
    id: 'pi_test',
    object: 'payment_intent',
    created: 1800000000,
    currency: 'pln',
    amount: 5000,
    amount_received: 0,
    amount_capturable: 5000,
    status: 'requires_capture',
    client_secret: 'pi_test_secret_dummy',
    metadata: {},
    capture_method: 'manual',
    payment_method_types: ['card'],
    ...overrides,
  }
  const writes = []
  const cache = new Map()
  const refunds = []
  const created = []
  let drop
  function request(url, { method, headers, body }) {
    const path = new URL(url).pathname
    const base = '/v1/payment_intents/' + intent.id
    if (method === 'GET' && path === base) return structuredClone(intent)
    if (method === 'GET' && path === '/v1/refunds') {
      const params = new URL(url).searchParams
      if (params.get('payment_intent') !== intent.id) throw Error('Wrong payment')
      const list = [...refunds].reverse()
      const index = params.has('starting_after')
        ? list.findIndex((r) => r.id === params.get('starting_after')) + 1
        : 0
      // Force pagination even with small fixtures.
      return {
        object: 'list',
        data: structuredClone(list.slice(index, index + 1)),
        has_more: index + 1 < list.length,
        url: path,
      }
    }
    if (method !== 'POST') throw Error('Unexpected request: ' + path)
    const key = new Headers(headers).get('idempotency-key')
    const params = new URLSearchParams(Buffer.from(body || []).toString())
    const fingerprint = path + '?' + params
    writes.push({ path, key, params })
    if (key && cache.has(key)) {
      const prior = cache.get(key)
      if (fingerprint !== prior.fingerprint) throw Error('Conflicting key')
      return structuredClone(prior.result)
    }
    let result = intent
    if (path === '/v1/payment_intents') {
      result = {
        ...intent,
        id: 'pi_created_' + created.length,
        amount: Number(params.get('amount')),
        currency: params.get('currency').toLowerCase(),
        capture_method: params.get('capture_method'),
      }
      if (params.get('confirm') !== 'true')
        Object.assign(result, { status: 'requires_payment_method', amount_capturable: 0 })
      created.push(result)
    } else if (path === '/v1/refunds') {
      const amount = Number(params.get('amount'))
      if (
        params.get('payment_intent') !== intent.id ||
        !(amount > 0) ||
        refunds.reduce((sum, r) => sum + r.amount, amount) > intent.amount_received
      )
        throw Error('Invalid refund')
      result = {
        object: 'refund',
        metadata: params.has('metadata[reserve_credit]')
          ? { reserve_credit: params.get('metadata[reserve_credit]') }
          : {},
        id: 're_' + refunds.length,
        status: 'succeeded',
        payment_intent: intent.id,
        currency: intent.currency,
        amount,
        created: intent.created,
      }
      refunds.push(result)
    } else if (path === base + '/capture' && intent.status === 'requires_capture') {
      if (Number(params.get('amount_to_capture')) !== intent.amount_capturable)
        throw Error('Unexpected capture amount')
      Object.assign(intent, {
        status: 'succeeded',
        amount_received: intent.amount_capturable,
        amount_capturable: 0,
      })
    } else if (path === base + '/cancel' && intent.status === 'requires_capture') {
      Object.assign(intent, { status: 'canceled', amount_capturable: 0 })
    } else throw Error('Unexpected mutation: ' + path)
    if (key) cache.set(key, { fingerprint, result: structuredClone(result) })
    if (drop && path.endsWith('/' + drop)) {
      drop = undefined
      throw Error('Simulated response loss after commit')
    }
    return structuredClone(result)
  }
  return {
    intent,
    writes,
    refunds,
    created,
    request,
    expireKeys: () => cache.clear(),
    loseNext: (operation) => {
      drop = operation
    },
  }
}
