import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { names } from './release.mjs'

const stable = /^reserve-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const candidate = /^reserve-v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-rc\.(?:0|[1-9]\d*)$/
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')

export function latest(tags) {
  // Compare decimal components numerically, independent of git's suffix sorting.
  let highest
  for (const tag of tags) {
    const match = stable.exec(tag)
    if (!match) continue
    const parts = match.slice(1).map(BigInt)
    const index = parts.findIndex((value, i) => value !== highest?.parts[i])
    if (!highest || (index >= 0 && parts[index] > highest.parts[index])) highest = { tag, parts }
  }
  if (!highest) throw new Error('No stable Reserve tag in this history')
  return highest.tag
}

export function notes(tag) {
  if (!stable.test(tag) && !candidate.test(tag)) throw new Error('Invalid Reserve tag')
  const version = tag.slice('reserve-v'.length)
  return Object.entries(names).map(([dir, name]) => {
    const pkg = JSON.parse(read(dir + '/package.json'))
    if (pkg.name !== name || pkg.version !== version) throw new Error('Tag mismatch for ' + name)
    const entry = read(dir + '/CHANGELOG.md').split(/^## /m).slice(1)
      .find(section => section.split('\n')[0].trim() === version)
    const body = entry?.slice(version.length).trim()
    if (!body) throw new Error('Missing changelog for ' + name)
    return '## ' + name + '\n\n' + body
  }).join('\n\n')
}

if (import.meta.main) {
  const arg = process.argv[2]
  if (arg === '--latest') {
    const tags = execFileSync('git', ['tag', '--merged', 'HEAD', '--list', 'reserve-v*'], { encoding: 'utf8' })
    console.log(latest(tags.split('\n')))
  } else console.log(notes(arg))
}
