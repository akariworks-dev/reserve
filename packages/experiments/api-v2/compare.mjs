// Copied into the isolated consumer. Compare the archives with the supplied workspace build.
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import * as host from '@akariworks/reserve'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { memoryStorage, verifyStorage } from '@akariworks/reserve-testing'
import { exerciseOperations } from './contract/operation-scenario.js'
import { catalog, clock } from './contract/fixtures.ts'

const baseline = path => import(pathToFileURL(join(process.argv[2], path)))
const old = await baseline('engine/dist/index.js')
const oldTesting = await baseline('testing/index.js')
const oldWindow = await baseline('engine/dist/extensions.js')
async function scenario(createReserve, storage, window) {
  let seq = 0
  const store = storage(catalog())
  const delivered = []
  const reserve = createReserve({
    clock, storage: () => store, newId: () => 'id-' + ++seq,
    settings: { pendingMs: 120000 }, outbox: ['audit'],
    policies: { booking: [window({ minimumNoticeMinutes: 30 })] },
    plugins: [{
      name: 'journal', consumers: [{ name: 'audit', deliver(event) { delivered.push(event) } }],
    }],
  })
  const api = reserve.forRequest({ scope: 'clinic', principal: 'customer' })
  const results = []
  await exerciseOperations(async (operation, input, action) => {
    const [group, method] = operation.split('.')
    const result = await api[group][method](input)
    results.push([operation, result])
    if (action) assert.deepEqual(await api[group][method](input), result)
    return result
  })
  const worker = reserve.outbox
  for (let i = 0; i < 10; i++) {
    const report = await worker.drainOutbox({ scope: 'clinic' })
    assert.deepEqual(report.failures, [])
    if (!report.delivered) break
  }
  assert.equal(delivered.length, 8)
  return { results, delivered, journal: store.inspect() }
}
assert.deepEqual(await scenario(host.createReserve, memoryStorage, bookingWindowPolicy),
  await scenario(old.createReserve, oldTesting.memoryStorage, oldWindow.bookingWindowPolicy))
await verifyStorage(memoryStorage({ services: [], resources: [] }))
const scope = new URL('./node_modules/@akariworks/', import.meta.url)
const entries = new Map()
const values = new Set()
for (const name of process.argv.slice(3)) {
  const dir = new URL(name + '/', scope)
  const pkg = JSON.parse(readFileSync(new URL('package.json', dir)))
  for (const [key, files] of Object.entries(pkg.exports)) {
    const path = pkg.name + key.slice(1)
    const runtime = await import(path)
    for (const value of Object.values(runtime)) values.add(value)
    entries.set(path, { runtime, file: fileURLToPath(new URL(files.types, dir)) })
  }
}
const { default: ts } = await baseline('node_modules/typescript-api/lib/typescript.js')
const program = ts.createProgram([...entries.values()].map(e => e.file), {
  module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true, noEmit: true,
})
const checker = program.getTypeChecker()
const format = ts.createCompilerHost(program.getCompilerOptions())
for (const source of program.getSourceFiles()) {
  if (!source.fileName.startsWith(fileURLToPath(scope) + 'reserve')) continue
  const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
  if (errors.length) throw Error(ts.formatDiagnostics(errors, format))
}
let runtimeNames = 0
let typeNames = 0
for (const [path, { runtime, file }] of entries) {
  const source = program.getSourceFile(file)
  const declared = checker.getExportsOfModule(checker.getSymbolAtLocation(source)).map(s => s.name)
  for (const key of Object.keys(runtime)) assert.ok(declared.includes(key), path + ' lacks ' + key)
  const types = declared.filter(key => !Object.hasOwn(runtime, key))
  if (path === '@akariworks/reserve') {
    assert.deepEqual(Object.keys(runtime), ['ConfigurationError', 'ReservationError', 'createReserve'])
    assert.deepEqual(types.sort(), ['BookingDefinition', 'CalendarSnapshot', 'Host', 'RequestContext',
      'ReserveObservation', 'ReserveObserver', 'ReserveOptions', 'Settings'])
  }
  runtimeNames += Object.keys(runtime).length
  typeNames += types.length
}
console.log('Operation, replay, delivery and storage comparison passed')
console.log({ paths: entries.size, runtimeNames, distinctValues: values.size, typeNames })
