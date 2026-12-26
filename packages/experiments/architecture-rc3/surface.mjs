import { readFileSync, readdirSync } from 'node:fs'
import ts from 'typescript-api'
import * as facade from '@akariworks/reserve/series-support'
const used = new Set()
for (const name of readdirSync('../../recurrence/src').filter((n) => n.endsWith('.ts'))) {
  const f = ts.createSourceFile(
    name,
    readFileSync('../../recurrence/src/' + name, 'utf8'),
    ts.ScriptTarget.Latest,
  )
  for (const node of f.statements) {
    if (
      !ts.isImportDeclaration(node) ||
      node.moduleSpecifier.text !== '@akariworks/reserve/series-support'
    )
      continue
    const bindings = node.importClause.namedBindings
    if (!ts.isNamedImports(bindings)) throw Error('check wildcard import')
    for (const e of bindings.elements) used.add((e.propertyName ?? e.name).text)
  }
}
const dirs = JSON.parse(readFileSync('../../package.json', 'utf8')).workspaces
const rootOutputs = dirs.filter(
  (dir) =>
    JSON.parse(readFileSync('../../' + dir + '/tsconfig.json', 'utf8')).compilerOptions.outDir ===
    '.',
)
console.log(
  JSON.stringify(
    {
      total: Object.keys(facade).length,
      imports: [...used].sort(),
      outsideRecurrence: Object.keys(facade).filter((key) => !used.has(key)),
      rootOutputs,
    },
    null,
    2,
  ),
)
