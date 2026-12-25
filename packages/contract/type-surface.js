// Run from a built checkout. Compare symbol identity, not just exported names.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript-api'
import { program, root, manifest, workspaces, workspaceOf } from './public-api.js'

const checker = program.getTypeChecker()
const entries = []
const origins = new Map()
for (const dir of workspaces) {
  const pkg = manifest(dir)
  for (const [subpath, entry] of Object.entries(pkg.exports)) {
    const path = pkg.name + subpath.slice(1)
    const source = program.getSourceFile(resolve(root, dir, entry.types))
    const runtime = await import(path)
    entries.push(path)
    for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(source))) {
      if (Object.hasOwn(runtime, symbol.name)) continue
      const origin = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
      if (!origins.has(origin)) origins.set(origin, [])
      origins.get(origin).push({ path, name: symbol.name, files: new Set() })
    }
  }
}

const paths = new Map(entries.map(path => [path, new Map()]))
for (const aliases of origins.values()) {
  for (const alias of aliases) paths.get(alias.path).set(alias.name, alias)
}

const files = execFileSync('git', ['ls-files', '-z', '--', '*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.mjs'],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
for (const file of files) {
  const source = ts.createSourceFile(file, readFileSync(resolve(root, file), 'utf8'), ts.ScriptTarget.Latest)
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const types = paths.get(node.moduleSpecifier?.text)
      const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause
      if (types && names && (ts.isNamedImports(names) || ts.isNamedExports(names))) {
        for (const item of names.elements) types.get((item.propertyName ?? item.name).text)?.files.add(file)
      }
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && node.qualifier) {
      let name = node.qualifier
      while (ts.isQualifiedName(name)) name = name.left
      paths.get(node.argument.literal.text)?.get(name.text)?.files.add(file)
    }
    for (const doc of node.jsDoc ?? []) visit(doc)
    ts.forEachChild(node, visit)
  }
  visit(source)
}

// Replace only the root seen by consumers. Keep the actual declarations
// and every runtime name. The virtual file never changes the built package.
const engine = manifest('engine').name
const retained = [...origins.values()].filter(group => group.length === 1 && group[0].path === engine)
  .map(([item]) => item.name)
const facade = resolve(root, 'contract/reduced-root.d.ts')
const values = Object.keys(await import(engine))
const contents = [
  `export { ${values.join(', ')} } from '../engine/dist/index.js'`,
  `export type { ${retained.join(', ')} } from '../engine/dist/index.js'`,
].join('\n')
const options = { ...program.getCompilerOptions(), paths: { [engine]: [facade] } }
const host = ts.createCompilerHost(options)
const { fileExists, readFile } = host
host.fileExists = path => resolve(path) === facade || fileExists(path)
host.readFile = path => resolve(path) === facade ? contents : readFile(path)
const trial = ts.createProgram(program.getRootFileNames(), options, host)
if (!trial.getSourceFile(facade)) throw Error('The reduced root was not used')
for (const source of trial.getSourceFiles()) {
  if (source.fileName !== facade && !workspaces.includes(workspaceOf(source))) continue
  const errors = trial.getSemanticDiagnostics(source)
  if (errors.length) throw Error(ts.formatDiagnostics(errors, host))
}

const symbols = [...origins].map(([origin, aliases]) => ({
  kind: origin.flags & ts.SymbolFlags.Type ? 'type' : 'typeof',
  exports: aliases.map(({ path, name, files }) => ({ path, name, files: [...files] })),
}))
console.log(JSON.stringify({ entries, retained, symbols }, null, 2))
