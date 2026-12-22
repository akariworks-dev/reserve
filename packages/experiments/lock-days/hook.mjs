// Reproduce the rejected joined protocol only in the explicit trial process.
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'

if (process.argv[2] !== 'days') throw Error('Expected the unrestricted days trial')
const patches = new Map([
  [new URL('../../postgres/index.js', import.meta.url).href,
    ['openWriter(query, usable, pending, singleCreate)', 'openWriter(query, usable, pending, true)']],
  [new URL('../../engine/dist/execution.js', import.meta.url).href,
    ['executeCommand(tx, options, prepare(), details)', 'executeCommand(tx, options, prepare(), details, tx.lockCreation?.bind(tx))']],
])
registerHooks({
  load(url, context, next) {
    if (!patches.has(url)) return next(url, context)
    const [before, after] = patches.get(url)
    const source = readFileSync(new URL(url), 'utf8')
    if (source.split(before).length !== 2) throw Error('Review build before running the lock trial')
    return { format: 'module', shortCircuit: true, source: source.replace(before, after) }
  },
})
