// Research versions may share a filename with an existing stable release.
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const output = await mkdtemp(join(tmpdir(), 'reserve-trial-'))
try {
  for (const script of ['pack-local.js', 'contract/archives.js', 'contract/archives-payload.mjs']) {
    execFileSync(process.execPath, [script, output], { stdio: 'inherit' })
  }
} finally {
  await rm(output, { recursive: true, force: true })
}
