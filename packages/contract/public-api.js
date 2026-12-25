// Run after the build to review a proposed baseline. Tests never update it.
import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript-api'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const manifest = (name) =>
  JSON.parse(readFileSync(resolve(root, name, 'package.json'), 'utf8'))
export const { workspaces } = manifest('.')
const entries = workspaces.flatMap((name) => {
  const pkg = manifest(name)
  return Object.entries(pkg.exports).map(([path, entry]) => [
    pkg.name + path.slice(1),
    resolve(root, name, entry.types),
  ])
})

export const program = ts.createProgram(
  entries.map(([, file]) => file),
  {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    noEmit: true,
  },
)

export const workspaceOf = (source) => relative(root, source.fileName).split(sep)[0]

export async function publicApi() {
  const checker = program.getTypeChecker()
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
  const sections = []
  const declarations = new Set()

  // Follow references to local helpers such as Client and Row, including cycles.
  // Stop at external types (pg, Payload, TypeScript standard library).
  function collect(symbol) {
    if (!symbol) return
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    for (const decl of symbol.declarations ?? []) {
      const statement = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl
      if (!ts.isSourceFile(statement.parent) || declarations.has(statement)) continue
      if (!workspaces.includes(workspaceOf(statement.getSourceFile()))) continue
      declarations.add(statement)
      function visit(node) {
        if (ts.isIdentifier(node)) collect(checker.getSymbolAtLocation(node))
        ts.forEachChild(node, visit)
      }
      visit(statement)
    }
  }

  for (const [name, file] of entries) {
    const module = checker.getSymbolAtLocation(program.getSourceFile(file))
    const exports = checker.getExportsOfModule(module)
    for (const symbol of exports) collect(symbol)
    const runtime = await import(name)
    sections.push(
      [
        name,
        'JS ' +
          Object.keys(runtime)
            .sort()
            .map((key) => key + ':' + typeof runtime[key])
            .join(' '),
        'TS ' +
          exports
            .map((symbol) => symbol.name)
            .sort()
            .join(' '),
      ].join('\n'),
    )
  }

  // Group by package, so moving a declaration between internal files is harmless.
  for (const name of workspaces) {
    const types = [...declarations]
      .filter((node) => workspaceOf(node.getSourceFile()) === name)
      .map((node) => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()))
    sections.push([manifest(name).name + ' declarations', ...types.sort()].join('\n'))
  }
  return sections.sort().join('\n\n') + '\n'
}

if (import.meta.main) process.stdout.write(await publicApi())
