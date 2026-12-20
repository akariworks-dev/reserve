import { randomUUID } from 'node:crypto'
import * as cms from 'payload'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { createPayloadStorage, reservationPlugin } from '@akariworks/reserve-payload'
import { createReserveClient } from '@akariworks/reserve-sdk'
import { catalog, connectionString, context, visit } from './visit.ts'

// Private test harness. Only the local SDK can reach these handlers.
const plugin = reservationPlugin({ layout: 'indexed', authorize: () => context })
const config = await cms.buildConfig({
  secret: randomUUID(),
  collections: [{ slug: 'users', auth: true, fields: [] }],
  typescript: { autoGenerate: false },
  db: postgresAdapter({ pool: { connectionString }, push: true }),
  plugins: [plugin],
})
const payload = await cms.getPayload({ config })
try {
  await createPayloadStorage(payload, { scope: context.scope, layout: 'indexed' }).syncCatalog(catalog)
  const routes = payload.config.endpoints
  function localRequest(api:
    | { createLocalReq(options: object, payload: cms.Payload): Promise<cms.PayloadRequest> }
    | { createPayloadRequest(options: { payload: cms.Payload }): Promise<cms.PayloadRequest> }
  ) {
    return 'createLocalReq' in api ? api.createLocalReq({}, payload) : api.createPayloadRequest({ payload })
  }
  const client = createReserveClient({
    baseURL: 'https://checkout.invalid',
    async fetch(input, init) {
      const http = new Request(input, init)
      const path = new URL(http.url).pathname
      const route = routes && routes.find(item => item.path === path && item.method === 'post')
      if (!route) throw Error('Unknown route ' + path)
      const req = await localRequest(cms)
      req.json = () => http.json()
      return route.handler(req)
    },
  })
  console.log(await visit(client))
} finally {
  await payload.destroy()
}
