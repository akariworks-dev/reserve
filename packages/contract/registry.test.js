import assert from 'node:assert/strict'
import test from 'node:test'
import { audit, channel, taggedNames } from '../registry.mjs'

test('staging requires an explicit matching channel', () => {
  assert.equal(channel('1.2.0', 'stable'), 'latest')
  assert.equal(channel('2.0.0-rc.3', 'rc'), 'next')
  for (const [v, mode] of [['1.2.0','rc'],['1.2.0-rc.3','stable'],['1.2.0-beta.1','rc'],
    ['1.2.00','stable'],['1.2.0','latest'],['1.2.0-rc.01','rc']]) {
    assert.throws(() => channel(v, mode))
  }
})

test('latest uses only workspaces present at the stable tag and reports every failure', async () => {
  const packages = taggedNames('1.2.0', path => path === 'package.json'
    ? { workspaces:['engine','contracts','sdk','postgres'] }
    : { version:'1.2.0', name:'@akariworks/reserve' + (path.startsWith('engine/') ? '' : '-' + path.split('/')[0]) })
  const seen = new Set()
  const registry = async url => {
    const name = decodeURIComponent(new URL(url).pathname.slice(1,-7))
    seen.add(name)
    return Response.json({ name, version:'1.2.0', dist:{integrity:'sha512-test'} })
  }
  await audit('1.2.0', packages, registry)
  assert.deepEqual(seen, new Set(packages))
  await assert.rejects(audit('1.2.0', packages, url => {
    if (url.includes('contracts')) return new Response(null,{status:404})
    if (url.includes('sdk')) return Response.json({name:'wrong'})
    if (url.includes('postgres')) throw Error('timeout')
    return registry(url)
  }), /contracts: HTTP 404[\s\S]*sdk: invalid metadata[\s\S]*postgres: timeout/)
  await assert.rejects(audit('1.3.0', packages, registry), /latest is 1.2.0/)
})

test('preflight skips identical releases and rejects collisions and rollbacks', async () => {
  const { pending } = await import('../registry.mjs')
  const artifacts = [{ name:'pkg', integrity:'sha512-tested' }]
  const registry = (version, hash) => async () => Response.json({
    name:'pkg', 'dist-tags':{latest:version},
    versions:{[version]:{dist:{integrity:hash}}},
  })
  const check = (v, hash) => pending(artifacts,'1.2.0','stable',registry(v,hash))
  assert.deepEqual(await check('1.1.0'),artifacts)
  assert.deepEqual(await check('0.0.0-stage'),artifacts)
  assert.deepEqual(await check('1.2.0','sha512-tested'),[])
  await assert.rejects(check('1.2.0','sha512-different'),/archive mismatch/)
  await assert.rejects(check('1.10.0'),/Cannot replace/)
  await assert.rejects(pending(artifacts,'1.2.0','stable',async()=>new Response(null,{status:503})),/503/)
})

test('new package bootstrap is opt-in and limited to RC staging', async () => {
  const { pending } = await import('../registry.mjs')
  const artifacts = [{ name:'pkg', integrity:'sha512-tested' }]
  const missing = async () => new Response(null, {status:404})
  await assert.rejects(pending(artifacts,'1.2.0-rc.1','rc',missing), /404/)
  await assert.rejects(pending(artifacts,'1.2.0','stable',missing,true), /404/)
  assert.deepEqual(await pending(artifacts,'1.2.0-rc.1','rc',missing,true), artifacts)
})

test('stable audit includes only the companion packages declared at each release', async () => {
  const { names } = await import('../release.mjs')
  const seen = new Set()
  for (const version of ['1.2.0','1.3.0','1.4.0','1.5.0']) {
    const workspaces = Object.keys(names).filter(dir =>
      (version !== '1.2.0' || dir !== 'calendar') && (version >= '1.4.0' || dir !== 'recurrence') &&
      (version === '1.5.0' || dir !== 'waitlist'))
    const packages = taggedNames(version, path => path === 'package.json'
      ? { workspaces } : { version, name:names[path.split('/')[0]] })
    seen.clear()
    await audit(version, packages, async url => {
      const name = decodeURIComponent(new URL(url).pathname.slice(1,-7))
      seen.add(name)
      return Response.json({ name, version, dist:{ integrity:'sha512-test' } })
    })
    assert.equal(seen.size, workspaces.length)
    assert.equal(seen.has('@akariworks/reserve-calendar'), version !== '1.2.0')
    assert.equal(seen.has('@akariworks/reserve-recurrence'), version >= '1.4.0')
    assert.equal(seen.has('@akariworks/reserve-waitlist'), version === '1.5.0')
  }
})

test('direct publication never rolls next back and checks published integrity', async () => {
  const { pending } = await import('../registry.mjs')
  const artifacts = [{ name: 'pkg', integrity: 'sha512-tested' }]
  const check = (next, integrity) => pending(artifacts, '1.3.0-rc.10', 'rc', async () =>
    Response.json({
      name: 'pkg', 'dist-tags': { next },
      versions: integrity ? { '1.3.0-rc.10': { dist: { integrity } } } : {},
    }))
  assert.deepEqual(await check('1.3.0-rc.9'), artifacts)
  assert.deepEqual(await check('1.3.0-rc.10', 'sha512-tested'), [])
  await assert.rejects(check('1.3.0-rc.11'), /Cannot replace/)
  await assert.rejects(check('1.4.0-rc.1'), /Cannot replace/)
  await assert.rejects(check('1.3.0-rc.9', 'sha512-tested'), /Distribution tag mismatch/)
  await assert.rejects(check('1.3.0-rc.10', 'sha512-other'), /archive mismatch/)
})
