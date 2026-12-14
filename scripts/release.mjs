/** Read-only release preflight. Usage: node scripts/release.mjs legacy-v5.0.0-rc.1 */
import { existsSync, readFileSync } from 'node:fs'

const json = (file) => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'))
const { name, repository, version } = json('package.json')
const tag = process.argv[2]
if (
  name !== '@wojtowicz-artur/reservation-engine' ||
  repository?.url !== 'git+https://github.com/akariworks-dev/reserve.git'
) {
  throw new Error('Review the package identity before publishing')
}
if (tag !== 'legacy-v' + version || !/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version)) {
  throw new Error('Expected the exact package version tag for a stable or RC release')
}
const rc = version.includes('-rc.')
const prerelease = existsSync(new URL('../.changeset/pre.json', import.meta.url))
  ? json('.changeset/pre.json')
  : null
if (rc ? prerelease?.tag !== 'rc' || prerelease.mode !== 'pre' : prerelease !== null) {
  throw new Error('Changesets prerelease mode does not match the package version')
}
const matches = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')
  .split(/^## /m)
  .slice(1)
const notes = matches
  .find((section) => {
    const heading = section.split('\n')[0]
    return (
      heading === version ||
      heading === '[' + version + ']' ||
      heading.startsWith('[' + version + '] - ')
    )
  })
  ?.split('\n')
  .slice(1)
  .join('\n')
  .trim()
if (!notes) throw new Error('Missing changelog entry for ' + version)
if (process.argv[3] === '--notes') process.stdout.write(notes + '\n')
else process.stdout.write(rc ? 'rc' : 'latest')
