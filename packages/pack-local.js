// Build installable, private tarballs without publishing a registry release.
import { execFileSync } from 'node:child_process'
import { readFile, copyFile, cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const output = resolve('dist')
await mkdir(output, { recursive: true })
const staging = await mkdtemp(join(tmpdir(), 'reserve-pack-'))
try {
  const { workspaces } = JSON.parse(await readFile('package.json', 'utf8'))
  for (const name of workspaces) {
    const manifest = JSON.parse(await readFile(join(name, 'package.json'), 'utf8'))
    const compiled = manifest.files.includes('dist')
    const target = join(staging, name)
    await mkdir(target)
    for (const file of await readdir(name)) {
      if (file === 'package.json' || file.endsWith('.js') || file.endsWith('.d.ts')) {
        await copyFile(join(name, file), join(target, file))
      }
    }
    await copyFile('../LICENSE', join(target, 'LICENSE'))
    if (compiled) await cp(join(name, 'dist'), join(target, 'dist'), { recursive: true })
    const report = JSON.parse(execFileSync(process.execPath, [
      process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', output,
    ], { cwd: target, encoding: 'utf8' }))
    // npm 11 returns an array. npm 12 keys the report by package name.
    const archives = Object.values(report)
    const [archive] = archives
    if (archives.length !== 1 || archive?.name !== '@reserve/' + name || !Array.isArray(archive.files)) {
      throw Error('Unexpected npm pack result for ' + name)
    }
    const files = new Set(archive.files.map(f => f.path))
    const required = ['LICENSE']
    for (const { types, default: entry } of Object.values(manifest.exports)) {
      required.push(types.replace(/^\.\//, ''), entry.replace(/^\.\//, ''))
    }
    if (name === 'engine') required.push('dist/plan.js', 'dist/domain/bookingPolicies.d.ts')
    if (!required.every(file => files.has(file))) throw Error('Incomplete archive ' + name)
    console.log(archive.filename, archive.integrity)
  }
} finally {
  await rm(staging, { recursive: true, force: true })
}
