import { cp, mkdir, readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('.', import.meta.url))
process.chdir(cwd)
// Copy built workspaces so that their peer dependencies resolve here.
await mkdir('node_modules/@akariworks', { recursive: true })
for (const name of ['engine', 'contracts', 'sdk', 'testing', 'payload', 'recurrence', 'waitlist', 'plugin-webhooks']) {
  const { default: pkg } = await import('../../' + name + '/package.json', { with: { type: 'json' } })
  const dest = 'node_modules/' + pkg.name
  await mkdir(dest, { recursive: true })
  await cp('../../' + name, dest, { recursive: true, filter: path => !path.endsWith('/node_modules') })
}
await mkdir('dist/contract', { recursive: true })
await mkdir('dist/payload', { recursive: true })
await cp('../../examples/payload3-import.js', 'dist/examples/payload3-import.js')
for (const file of ['visit.ts', 'payload.ts', 'payload-waitlist.ts']) {
  await cp('../../examples/checkout/' + file, 'dist/examples/checkout/' + file)
}
for (const file of ['request.js', 'request.d.ts', 'owned.js', 'owned.d.ts', 'session.js', 'session.d.ts']) await cp('../../payload/' + file, 'dist/payload/' + file)
for (const file of ['payload.test.js','payload-series.js','payload-waitlist.js','payload-journal.js','waitlist-shutdown.ts','payload.ts','payload-consumer.ts','payload-transport.ts','tsconfig.json','tsconfig.payload.json',
  'fixtures.ts','transaction-lifetime.ts','series-occupancy.ts','outbox-recovery.ts','intent-payload.ts','loopback.ts','command-lock.js','postgres-lock.ts']) {
  await cp('../../contract/' + file, 'dist/contract/' + file)
}
const { version } = JSON.parse(await readFile('node_modules/payload/package.json'))
if (!version.startsWith('3.')) throw Error('Expected Payload 3')
const options = { stdio: 'inherit', env: { ...process.env, PAYLOAD_MAJOR: '3' } }
// Compile the adapter itself against v3 as well as checking the consumer.
execFileSync('tsc', ['-p', 'node_modules/@akariworks/reserve-payload', '--noEmit'], options)
execFileSync('tsc', ['-p', 'dist/contract/tsconfig.payload.json'], options)
// Payload 3 keeps its PostgreSQL reconnect listener alive after destroy().
execFileSync(process.execPath, ['--test', '--test-force-exit', 'dist/contract/payload.test.js'], options)
