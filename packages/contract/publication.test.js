import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyPublication } from '../verify-publication.mjs'

const version = '1.3.0-rc.6'
const integrity = 'sha512-' + createHash('sha512').update('archive').digest('base64')
const engine = { name: '@akariworks/reserve', integrity }
const sdk = { name: '@akariworks/reserve-sdk', integrity }
const root = 'https://registry.npmjs.org/'
const tarball = root + '@akariworks/reserve/-/reserve-1.3.0-rc.6.tgz'
const metadata = (name = engine.name, url = tarball, next = version, hash = integrity) => Response.json({
  name, 'dist-tags': { next }, versions: { [version]: { dist: { integrity: hash, tarball: url } } },
})

test('delayed version, tag and tarball converge after several minutes without repeating successful downloads', async () => {
  let ms = 0
  let sdkReads = 0
  const sdkUrl = root + '@akariworks/reserve-sdk/-/reserve-sdk-1.3.0-rc.6.tgz'
  await verifyPublication([engine, sdk], version, 'rc', {
    now: () => ms, wait: async delay => { ms += delay }, report: () => {},
    request: async (url, options) => {
      assert.equal(options.method ?? 'GET', 'GET')
      assert.equal(options.redirect, 'error')
      if (url === root + '@akariworks%2freserve-sdk') return metadata(sdk.name, sdkUrl)
      if (url === sdkUrl) {
        sdkReads++
        return new Response('archive')
      }
      if (url === tarball) return ms < 480000 ? new Response(null, { status: 404 }) : new Response('archive')
      assert.equal(url, root + '@akariworks%2freserve')
      if (ms === 0) throw new DOMException('slow', 'TimeoutError')
      if (ms === 15000) return new Response(null, { status: 429 })
      if (ms < 180000) return Response.json({ name: engine.name, versions: {}, 'dist-tags': {} })
      if (ms < 240000) return metadata(engine.name, tarball, '1.3.0-rc.5')
      return metadata()
    },
  })
  assert.equal(ms, 480000)
  assert.equal(sdkReads, 1)
})

test('invalid metadata, unexpected download hosts, forbidden requests and corrupted bytes stop immediately', async () => {
  for (const [response, expected] of [
    [() => metadata(engine.name, tarball, version, 'wrong'), /Published archive mismatch/],
    [() => metadata(engine.name, 'https://example.org/archive.tgz'), /Unexpected tarball URL/],
    [() => new Response(null, { status: 403 }), /HTTP 403/],
    [url => url === tarball ? new Response('corrupt') : metadata(), /Downloaded archive mismatch/],
  ]) {
    await assert.rejects(verifyPublication([engine], version, 'rc', {
      request: response, wait: () => assert.fail('unexpected retry'), report: () => {},
    }), expected)
  }
})

test('stable verification reports the unresolved download at the deadline', async () => {
  let ms = 0
  const url = tarball.replace('-rc.6', '')
  await assert.rejects(verifyPublication([engine], '1.3.0', 'stable', {
    now: () => ms, wait: async delay => { ms += delay }, report: () => {}, timeoutMs: 20000,
    request: async path => path === url ? new Response(null, { status: 503 }) : Response.json({
      name: engine.name, 'dist-tags': { latest: '1.3.0' },
      versions: { '1.3.0': { dist: { integrity, tarball: url } } },
    }),
  }), /timed out: @akariworks\/reserve: tarball HTTP 503/)
  assert.equal(ms, 20000)
})

test('historical checks ignore a moved next tag and still verify the exact download', async () => {
  const verify = bytes => verifyPublication([engine], version, 'rc', {
    checkTag: false,
    request: async url => url === tarball ? new Response(bytes) : metadata(engine.name, tarball, '1.4.0-rc.1'),
  })
  await verify('archive')
  await assert.rejects(verify('changed'), /Downloaded archive mismatch/)
})
