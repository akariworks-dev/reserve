import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'

export async function attributeLocks(raw, lines) {
  const rows = new Map()
  const calibration = []
  for (const w of raw.filter((w) => w.type === 'wave')) {
    for (const row of w.rows) {
      assert(!rows.has(row.id))
      row.waits = []
      rows.set(row.id, row)
    }
  }
  let acquisitions = 0
  for await (const line of lines) {
    const entry = JSON.parse(line)
    assert(
      !['FATAL', 'PANIC', 'ERROR'].includes(entry.error_severity) || entry.user === undefined,
      'Unexpected database error ' + entry.state_code,
    )
    // The earlier "still waiting" record describes the same wait. Use ONLY
    // completed acquisitions. A single SELECT FOR UPDATE can wait more than once.
    const wait = /^process (\d+) acquired (\w+) on (.+) after ([0-9.]+) ms$/.exec(entry.message)
    if (!wait) continue
    const tag = /^\/\*pilot:([\w-]+):(\w+)\*\//.exec(entry.statement ?? '')
    if (entry.application_name !== 'pilot-worker' && tag?.[1] !== 'check') continue
    assert(tag, 'Unattributed worker lock')
    const [, id, stage] = tag
    const ms = Number(wait[4])
    assert(ms > 0 && Number(wait[1]) === entry.pid)
    if (id === 'check') {
      calibration.push(ms)
      continue
    }
    const row = rows.get(id)
    assert(row && row.pid === entry.pid && row.calls[stage], 'Unexpected lock attribution')
    const type = wait[3].split(' ')[0]
    row.waits.push({ stage, type, ms })
    acquisitions++
  }
  assert(calibration.length === 1 && calibration[0] >= 35, 'Missing the controlled lock wait')
  for (const row of rows.values()) {
    const byStage = {}
    for (const { stage, ms } of row.waits) byStage[stage] = (byStage[stage] ?? 0) + ms
    for (const [k, v] of Object.entries(byStage))
      assert(v <= row.ms[k] + 1, 'Server wait exceeds query time')
  }
  raw[0].calibration = calibration[0]
  raw.at(-1).loggedWaits = acquisitions
  return rows.size
}

if (import.meta.main) {
  const raw = readFileSync('samples.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const input = createInterface({ input: createReadStream('pilot.json') })
  const commands = await attributeLocks(raw, input)
  writeFileSync('data.jsonl', raw.map((w) => JSON.stringify(w)).join('\n') + '\n')
  console.error('Verified', commands, 'commands,', raw.at(-1).loggedWaits, 'recorded lock waits')
}
