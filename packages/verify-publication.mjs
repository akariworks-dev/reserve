import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { channel } from './registry.mjs'

// Registry metadata and tarballs can become visible several minutes apart.
// Only retry reads. An integrity mismatch must always stop verification.
async function check({ name, integrity }, version, tag, request, signal) {
  const root = 'https://registry.npmjs.org/'
  const url = root + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz'
  const options = { signal, redirect: 'error' }
  const metadata = await request(root + name.replace('/', '%2f'), options)
  if (!metadata.ok) return retry(name, 'metadata', metadata.status)
  const pkg = await metadata.json()
  if (pkg.name !== name || !pkg.versions || !pkg['dist-tags']) throw Error('Invalid registry data for ' + name)
  const published = pkg.versions[version]
  if (!published) return name + ': version missing'
  if (published.dist?.integrity !== integrity) throw Error('Published archive mismatch for ' + name)
  if (tag && pkg['dist-tags'][tag] !== version) return name + ': waiting for ' + tag
  if (published.dist.tarball !== url) throw Error('Unexpected tarball URL for ' + name)
  const response = await request(url, options)
  if (!response.ok) return retry(name, 'tarball', response.status)
  const hash = createHash('sha512')
  for await (const chunk of response.body) hash.update(chunk)
  if ('sha512-' + hash.digest('base64') !== integrity) throw Error('Downloaded archive mismatch for ' + name)
}

function retry(name, resource, status) {
  const message = name + ': ' + resource + ' HTTP ' + status
  if (status === 404 || status === 408 || status === 429 || status >= 500) return message
  throw Error(message)
}

export async function verifyPublication(artifacts, version, mode, {
  request = fetch, wait = sleep, now = Date.now, report = console.log,
  timeoutMs = 15 * 60_000, checkTag = true,
} = {}) {
  const tag = channel(version, mode)
  const deadline = now() + timeoutMs
  let remaining = artifacts
  let reasons = []
  while (now() < deadline) {
    const results = await Promise.all(remaining.map(async artifact => {
      const signal = AbortSignal.timeout(Math.max(1, Math.min(30_000, deadline - now())))
      try {
        return await check(artifact, version, checkTag ? tag : null, request, signal)
      } catch (error) {
        if (error.name === 'TimeoutError' || error.name === 'AbortError' ||
            ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_SOCKET'].includes(error.cause?.code)) {
          return artifact.name + ': ' + error.message
        }
        throw error
      }
    }))
    remaining = remaining.filter((_, i) => results[i])
    if (!remaining.length) return
    reasons = results.filter(Boolean)
    report('Waiting for npm: ' + reasons.join(', '))
    await wait(Math.max(0, Math.min(15_000, deadline - now())))
  }
  throw Error('npm verification timed out: ' + reasons.join(', '))
}
