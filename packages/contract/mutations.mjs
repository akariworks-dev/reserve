import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'

// Change one expression in a fresh process. Neither sources nor dist are modified.
const cases = [
  ['capacity equality', 'domain/capacity', '?? 0) > quantity', '?? 0) >= quantity', 'concurrent writers'],
  ['hold expiry', 'lifecycle', 'claim.expiresAt > now', 'claim.expiresAt >= now', 'hold conversion'],
  ['service buffer', 'plan', 'service.bufferTimeAfter ?? 0', '0', 'policies and service buffers'],
  ['conflict', 'decision', "return 'slot_taken';", 'return scheduled;', 'concurrent writers'],
]
const target = file => new URL('../engine/dist/' + file + '.js', import.meta.url)
if (import.meta.main) {
  function run(index) {
    const args = index === undefined ? [] : ['--import', import.meta.url + '?case=' + index]
    const result = spawnSync(process.execPath, [...args, '--test-reporter=tap', 'contract/engine.test.js'],
      { encoding: 'utf8', timeout: 60000 })
    if (result.error) throw result.error
    assert(!result.signal, result.signal)
    return result
  }
  const baseline = run()
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr)
  const total = baseline.stdout.match(/^# tests (\d+)$/m)?.[1]
  assert(total, 'No baseline TAP summary')
  for (const [index, [name, file, before, , witness]] of cases.entries()) {
    assert.equal(readFileSync(target(file), 'utf8').split(before).length, 2, 'Update mutation: ' + name)
    const result = run(index)
    const failed = result.stdout.split('\n').filter(line => /^not ok \d+ - /.test(line))
    if (result.status !== 1 || !result.stdout.includes('# tests ' + total) ||
        !failed.some(line => line.includes(' - ' + witness))) {
      console.error(result.stdout, result.stderr)
      throw Error('Mutation survived or missing expected failure: ' + name)
    }
    console.log(JSON.stringify({ mutation: name, detectedBy: failed.map(line => line.split(' - ')[1]) }))
  }
} else {
  const [, file, before, after] = cases[Number(new URL(import.meta.url).searchParams.get('case'))]
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context)
      if (url !== target(file).href) return loaded
      return { ...loaded, source: loaded.source.toString().replace(before, after) }
    },
  })
}
