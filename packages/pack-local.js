// Build the same tarballs used for consumer tests and registry staging.
import { archiveName, names } from './release.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, copyFile, cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const output = resolve(process.argv[2] ?? 'dist')
await mkdir(output, { recursive: true })
const staging = await mkdtemp(join(tmpdir(), 'reserve-pack-'))
try {
  const { workspaces } = JSON.parse(await readFile('package.json', 'utf8'))
  const manifests = new Map()
  for (const name of workspaces) {
    manifests.set(name, JSON.parse(await readFile(join(name, 'package.json'), 'utf8')))
  }
  const { version } = manifests.get('engine')
  for (const [name, pkg] of manifests) {
    if (
      !version ||
      pkg.version !== version ||
      pkg.private || pkg.publishConfig?.access !== 'public' ||
      pkg.name !== names[name]
    ) {
      throw Error('Expected matching public AKARI packages in ' + name)
    }
    for (const [dependency, target] of [
      ...Object.entries(pkg.dependencies ?? {}),
      ...Object.entries(pkg.peerDependencies ?? {}),
    ]) {
      if (dependency.startsWith('@akariworks/') && (target !== version || !Object.values(names).includes(dependency))) {
        throw Error(name + ' must depend on ' + dependency + '@' + version)
      }
    }
  }

  const checksums = []
  for (const [name, manifest] of manifests) {
    const compiled = manifest.files.includes('dist')
    const target = join(staging, name)
    await mkdir(target)
    await copyFile(join(name, 'package.json'), join(target, 'package.json'))
    if (!compiled) {
      // Root outputs survive incremental builds. Only stage current modules
      // and the two handwritten declarations that have no JS counterpart.
      const files = { recurrence: ['context.d.ts'], waitlist: ['options.d.ts'] }[name] ?? []
      for (const source of await readdir(join(name, 'src'))) {
        if (!source.endsWith('.ts') || source.endsWith('.d.ts')) continue
        const stem = source.slice(0, -3)
        files.push(stem + '.js', stem + '.d.ts')
      }
      for (const file of files) await copyFile(join(name, file), join(target, file))
    }
    await copyFile(join(name, 'README.md'), join(target, 'README.md'))
    await copyFile('../LICENSE', join(target, 'LICENSE'))
    if (compiled) await cp(join(name, 'dist'), join(target, 'dist'), { recursive: true })
    const report = JSON.parse(
      execFileSync(
        process.execPath,
        [
          process.env.npm_execpath,
          'pack',
          '--json',
          '--ignore-scripts',
          '--pack-destination',
          output,
        ],
        { cwd: target, encoding: 'utf8' },
      ),
    )
    // npm 11 returns an array. npm 12 keys the report by package name.
    const archives = Object.values(report)
    const [archive] = archives
    if (
      archives.length !== 1 ||
      archive?.name !== manifest.name ||
      archive.filename !== archiveName(manifest) ||
      !Array.isArray(archive.files)
    ) {
      throw Error('Unexpected npm pack result for ' + name)
    }
    const files = new Set(archive.files.map((f) => f.path))
    const required = ['LICENSE', 'README.md']
    for (const { types, default: entry } of Object.values(manifest.exports)) {
      required.push(types.replace(/^\.\//, ''), entry.replace(/^\.\//, ''))
    }
    if (name === 'engine') required.push('dist/plan.js', 'dist/domain/bookingPolicies.d.ts')
    if (!required.every((file) => files.has(file))) throw Error('Incomplete archive ' + name)
    const bytes = await readFile(join(output, archive.filename))
    checksums.push(createHash('sha256').update(bytes).digest('hex') + '  ' + archive.filename)
    console.log(archive.filename, archive.integrity)
  }
  // dist may also contain older releases. Only cover files from this run.
  await writeFile(join(output, 'SHA256SUMS'), checksums.join('\n') + '\n')
} finally {
  await rm(staging, { recursive: true, force: true })
}
