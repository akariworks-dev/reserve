// Optional integrations follow the fixed workspace version. Changesets
// otherwise promotes every minor peer update to a major release of all packages.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { names } from './release.mjs'

const file = 'payload/package.json'
const peers = [names.recurrence, names.waitlist]
const read = path => readFileSync(path, 'utf8')
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
const original = read(file)
const payload = JSON.parse(original)
for (const peer of peers) {
  if (payload.peerDependencies[peer] !== payload.version ||
      !payload.peerDependenciesMeta[peer]?.optional || peer in payload.dependencies)
    throw Error('Expected the matching optional peer in Payload: ' + peer)
  delete payload.peerDependencies[peer]
  payload.dependencies[peer] = payload.version
}
try {
  write(file, payload)
  execFileSync('changeset', ['version'], { stdio: 'inherit' })
  const updated = JSON.parse(read(file))
  for (const peer of peers) {
    delete updated.dependencies[peer]
    updated.peerDependencies[peer] = updated.version
  }
  write(file, updated)
} catch (error) {
  writeFileSync(file, original)
  throw error
}

// Reserve numbers the first candidate rc.1. Later RCs retain the Changesets counter.
const version = JSON.parse(read('engine/package.json')).version
if (version !== payload.version) {
  const target = version.replace(/-rc\.0$/, '-rc.1')
  for (const dir of Object.keys(names)) {
    const path = dir + '/package.json'
    const pkg = JSON.parse(read(path))
    if (pkg.version !== version) throw Error('Unexpected version in ' + dir)
    if (version !== target) {
      pkg.version = target
      for (const deps of [pkg.dependencies, pkg.peerDependencies]) {
        for (const name of Object.values(names)) {
          if (deps?.[name] === version) deps[name] = target
        }
      }
      write(path, pkg)
    }
    // A fixed release can advance a package with no direct changes.
    const log = dir + '/CHANGELOG.md'
    const sections = read(log).split(/^## /m)
    if (sections[1]?.split('\n')[0].trim() !== version) throw Error('Missing entry in ' + log)
    // Changesets can repeat the same heading for each change to one dependency.
    sections[1] = sections[1].replaceAll(version, target)
      .replace(/^(?:- Updated dependencies\n){2,}/gm, '- Updated dependencies\n')
    if (sections[1].trim() === target)
      sections[1] = target + '\n\n- Align the package version with the Reserve workspace.\n\n'
    writeFileSync(log, sections.join('## '))
    // RC archives still point to the last stable installation.
    if (!target.includes('-')) {
      const file = dir + '/README.md'
      const readme = read(file)
        .replace(/^(Stable |\*\*Stable · )\d+\.\d+\.\d+/gm, (_, prefix) => prefix + target)
        .replace(/^(?:npm install |Install `@akariworks\/reserve).*$/gm, line =>
          line.replace(/(@akariworks\/reserve[\w-]*@)\d+\.\d+\.\d+(?![\d-])/g, (_, prefix) => prefix + target))
      writeFileSync(file, readme)
    }
  }
}
