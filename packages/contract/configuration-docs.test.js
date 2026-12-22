import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const root = resolve(import.meta.dirname, '..')
const { workspaces } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const guides = [
  '../README.md', 'README.md', 'integration.md',
  ...globSync('../docs/*.md', { cwd: root }),
  ...workspaces.map(name => name + '/README.md'),
]
const entryPoints = [
  'createReserve', 'createReservationEngine', 'createReserveFactory', 'createBookingFactory',
  'reservationPlugin', 'definePlugin', 'forRequest', 'createWaitlist', 'waitlistPlugin',
  'createPayloadWaitlist', 'createSeriesHandler', 'reservationSeriesPlugin',
  'bookingWindow', 'bookingWindowPolicy', 'reserve[.]importClaims', 'importPayload3Export',
]
const configure = new RegExp(String.raw`\b(?:${entryPoints.join('|')})\s*\(|\b(?:BookingPolicy|TransitionPolicy)\b`)

test('configuration examples compile against the public Reserve types', t => {
  const sources = new Map()
  const covered = new Set()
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
  for (const guide of ['../docs/legacy.md', 'integration.md', 'README.md', 'waitlist/README.md', 'calendar/README.md']) {
    assert.ok(covered.has(guide), 'Missing configuration examples in ' + guide)
  }
  t.diagnostic(sources.size + ' configuration examples across ' + covered.size + ' guides')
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
