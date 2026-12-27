import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript-api'

const root = resolve(import.meta.dirname, '..')
const { workspaces }: { workspaces: string[] } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const guides = [
  '../README.md', 'README.md', 'integration.md',
  ...globSync('../docs/*.md', { cwd: root }),
  ...workspaces.map(name => name + '/README.md'),
]
const entryPoints = [
  'createReserveClient', 'createSeriesClient', 'createWaitlistClient',
  'createReserve', 'createReservationEngine', 'createReserveFactory', 'createBookingFactory',
  'reservationPlugin', 'definePlugin', 'forRequest', 'createWaitlist', 'waitlistPlugin',
  'createPayloadWaitlist', 'createSeriesHandler', 'reservationSeriesPlugin', 'seriesInTransaction',
  'bookingWindowPolicy', 'reserve[.]importClaims', 'importPayload3Export',
]
const configure = new RegExp(String.raw`\b(?:${entryPoints.join('|')})\s*\(|\b(?:BookingPolicy|TransitionPolicy)\b`)

test('the getting started example confirms a booking using local workspace packages', () => {
  const guide = readFileSync(resolve(root, '../docs/getting-started.md'), 'utf8')
  const example = guide.match(/^```js\n([\s\S]*?)^```/m)
  assert.ok(example, 'Missing visit.mjs example')
  const output = execFileSync(process.execPath, ['--input-type=module'], {
    cwd: root, input: example[1], encoding: 'utf8', timeout: 15000,
  })
  assert.match(output.trim(), /^\S+ confirmed$/)
})

test('configuration and SDK examples compile against the public Reserve types', t => {
  const sources = new Map<string, string>()
  const covered = new Set<string>()
  for (const guide of guides) {
    const markdown = readFileSync(resolve(root, guide), 'utf8')
    for (const match of markdown.matchAll(/^```(?:ts|js|typescript|javascript)\s*\n([\s\S]*?)^```\s*$/gm)) {
      if (!configure.test(match[1])) continue
      // Each fence has its own module scope. Preserve the original line numbers.
      const line = markdown.slice(0, match.index).split('\n').length
      // Resolve dependencies from packages even for guides in the parent directory.
      const path = resolve(root, 'contract', guide.replaceAll('/', '-') + '.' + line + '.mts')
      covered.add(guide)
      sources.set(path, '\n'.repeat(line) + match[1])
    }
  }
  for (const guide of [
    '../docs/getting-started.md', '../docs/policies.md', '../docs/rest-api.md', '../docs/recurrence.md',
    '../docs/legacy.md', 'integration.md', 'README.md', 'waitlist/README.md', 'calendar/README.md',
    'recurrence/README.md',
  ]) {
    assert.ok(covered.has(guide), 'Missing examples in ' + guide)
  }
  t.diagnostic(sources.size + ' configuration and SDK examples across ' + covered.size + ' guides')
  const options = {
    strict: true, allowJs: true, noEmit: true, skipLibCheck: true,
    module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ESNext,
  }
  const host = ts.createCompilerHost(options)
  const read = host.readFile
  host.readFile = path => sources.get(path) ?? read(path)
  const context = resolve(import.meta.dirname, 'documentation-context.d.ts')
  const program = ts.createProgram([context, resolve(root, 'temporal.d.ts'), ...sources.keys()], options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, host))
})
