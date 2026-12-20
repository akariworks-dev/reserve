// Join a one-second Linux counter trace to completed diagnostic windows offline.
// The cgroup covers PostgreSQL. Disk timings cover the entire selected device.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

type Window = { startedAt: number; elapsedMs: number }

export function hostWindows(trace: string) {
  const samples = trace.trim().split(/^SAMPLE /m).slice(1).map(block => {
    const [seconds, ...lines] = block.trim().split('\n')
    const devices = lines.filter(line => /^\s*\d+\s+\d+\s+/.test(line))
    assert.equal(devices.length, 1, 'Expected one diskstats device per sample')
    const disk = devices[0].trim().split(/\s+/)
    const device = disk[0] + ':' + disk[1]
    const io = lines.find(line => line.startsWith(device + ' '))
    assert(io, 'Missing cgroup I/O for ' + device)
    const cpu = (key: string) => lines.find(line => line.startsWith(key + ' '))?.split(' ')[1]
    const counters = [
      cpu('usage_usec'), cpu('throttled_usec'), io.match(/\bwbytes=(\d+)/)?.[1],
      disk[7], disk[10], disk[18], disk[19],
    ].map(value => {
      assert(value && /^\d+$/.test(value), 'Missing counter or unsupported diskstats format')
      return BigInt(value)
    })
    // date +%s truncates. Place each sample at the midpoint of its second.
    return { at: Number(seconds) * 1000 + 500, device, counters }
  })
  assert(samples.length >= 2, 'Incomplete host trace')
  for (let i = 1; i < samples.length; i++) {
    const prior = samples[i - 1], current = samples[i]
    assert.equal(current.device, prior.device)
    assert(current.at > prior.at && current.at - prior.at <= 2000, 'Gap or clock change in trace')
    assert(current.counters.every((n, j) => n >= prior.counters[j]), 'Host counter reset')
  }
  let index = 0
  function nearest(at: number) {
    while (index + 1 < samples.length &&
      Math.abs(samples[index + 1].at - at) < Math.abs(samples[index].at - at)) index++
    assert(Math.abs(samples[index].at - at) <= 1000, 'Trace does not cover window')
    return samples[index]
  }
  return ({ startedAt, elapsedMs }: Window) => {
    const first = nearest(startedAt)
    const last = nearest(startedAt + elapsedMs)
    const sampleMs = last.at - first.at
    assert(sampleMs > 0, 'Window too short for host trace')
    const [cpuUs, throttledUs, writeBytes, writes, writeMs, flushes, flushMs] =
      last.counters.map((n, j) => Number(n - first.counters[j]))
    return {
      sampleMs, cpuCores: cpuUs / (1000 * sampleMs), throttledUs, writeBytes,
      disk: { device: first.device, writes, writeMs, flushes, flushMs },
    }
  }
}

if (import.meta.main) {
  const [trace, windows] = process.argv.slice(2)
  const host = hostWindows(readFileSync(trace, 'utf8'))
  for (const line of readFileSync(windows, 'utf8').trim().split('\n')) {
    const row = JSON.parse(line)
    console.log(JSON.stringify({ ...row, host: host(row) }))
  }
}
