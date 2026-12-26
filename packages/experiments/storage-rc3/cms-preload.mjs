// RC3-only loader, for disposable fixtures. Apply no changes on disk.
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
assert.equal(
  process.env.RESERVE_TEST_PG,
  'postgres://postgres:local@127.0.0.1:25432/reserve_contract',
)
const file = (name) => new URL('../../payload/' + name + '.js', import.meta.url).href
const helper = new URL('cms-options.mjs', import.meta.url).href
registerHooks({
  load(url, ctx, next) {
    if (url !== file('storage') && url !== file('catalog')) return next(url, ctx)
    let source = readFileSync(new URL(url), 'utf8')
    function replace(from, to) {
      assert.equal(
        source.split(from).length,
        2,
        'Unexpected Payload build. Check the RC3 revision.',
      )
      source = source.replace(from, () => to)
    }
    if (url === file('catalog'))
      replace('async function lockCatalogRows(', 'export async function lockCatalogRows(')
    else {
      source = "import { enhance, standalone } from '" + helper + "';\n" + source
      replace(
        'const names = collectionNames(collectionPrefix);',
        `
        const trial = arguments[1].trial ?? process.env.RESERVE_CMS_TRIAL
        const names = collectionNames(collectionPrefix);`,
      )
      replace(
        'return writer;',
        `return req && payload.db?.name==='postgres' && trial
        ? enhance(writer, { payload,scope,req,layout,names,expected,checked }, trial) : writer;`,
      )
      replace(
        'return {\n        joined: host !== undefined',
        'const store = {\n        joined: host !== undefined',
      )
      source = source.trimEnd()
      assert(source.endsWith('};\n}'))
      source =
        source.slice(0, -1) +
        `
        return !host && payload.db?.name==='postgres' && trial ? standalone(store,trial) : store
      }`
    }
    return { format: 'module', source, shortCircuit: true }
  },
})
