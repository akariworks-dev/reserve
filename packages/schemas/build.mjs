import { mkdir, writeFile } from 'node:fs/promises'
import Ajv from 'ajv/dist/2020.js'
import standaloneCode from 'ajv/dist/standalone/index.js'
import * as S from 'effect/Schema'
import * as config from './configuration.ts'
import * as providers from './providers.ts'

function document(shape, onExcessProperty) {
  const { schema, definitions } = S.toJsonSchemaDocument(shape, { onExcessProperty })
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', ...schema, $defs: definitions }
}

// Keep the engine's UTF-16 identifier limit and report errors at the original plugin and row.
const options = { code: { source: true, esm: true }, messages: false }
const ajv = new Ajv({ ...options, unicodeRegExp: false })
const predicates = new Map()
const groups = []
await mkdir('engine/dist/domain', { recursive: true })
for (const [name, shape] of Object.entries(config)) {
  const schema = document(shape, 'error')
  await writeFile('engine/dist/' + name + '.schema.json', JSON.stringify(schema, null, 2) + '\n')
  const entries = Object.entries(schema.properties).map(([field, rule]) => {
    // The merge loop checks each calendar separately, including the object's prototype.
    if (field === 'requiredCalendars') return field + ': Array.isArray'
    const key = JSON.stringify(rule)
    if (!predicates.has(key)) {
      const id = 'rule' + predicates.size
      ajv.addSchema(rule, id)
      predicates.set(key, id)
    }
    return field + ': ' + predicates.get(key)
  })
  groups.push('export const ' + name + ' = {' + entries.join(',') + '}')
}
await writeFile(
  'engine/dist/domain/configurationRules.js',
  [standaloneCode(ajv), ...groups, ''].join('\n'),
)

await mkdir('calendar/dist', { recursive: true })
const responses = new Ajv(options)
for (const [name, shape] of Object.entries(providers)) {
  responses.addSchema(document(shape, 'ignore'), name)
}
await writeFile('calendar/dist/responses.js', standaloneCode(responses))

// The recurrence parser loads the generated configuration rules through series-support.
const commands = await import('./commands.ts')
// Client tooling only. The HTTP registry checks field names before authorization.
await mkdir('contracts/dist/commands', { recursive: true })
for (const [name, shape] of Object.entries(commands)) {
  const schema = document(shape, 'error')
  await writeFile(
    'contracts/dist/commands/' + name + '.schema.json',
    JSON.stringify(schema, null, 2) + '\n',
  )
}
