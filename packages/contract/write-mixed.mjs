// Pick by request number, not worker. A slower worker must not reduce the
// fraction of traffic for the most popular member of staff.
export function mixedSlot(index, worker) {
  if (index % 5 !== 0) return { staff: worker + 1, day: index, hour: 0 }
  const visit = index / 5
  return { staff: 0, day: Math.floor(visit / 8), hour: visit % 8 }
}

export function mixedSummary(rows, summarize) {
  const groups = { shared: [], independent: [] }
  for (const { shared, ...sample } of rows) {
    groups[shared ? 'shared' : 'independent'].push(sample)
  }
  return Object.fromEntries(Object.entries(groups).map(([name, samples]) => {
    const { n, p50, p95, p99 } = summarize(samples, false)
    const average = key => samples.reduce((sum, sample) => sum + sample[key], 0) / n
    return [name, { n, p50, p95: p95.total, p99, mean: {
      total: average('total'), checkout: average('checkout'), held: average('held'),
      lockStatement: average(samples[0].dayGate === undefined ? 'catalogLock' : 'dayGate'),
    } }]
  }))
}
