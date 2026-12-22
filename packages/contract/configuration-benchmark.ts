// Compare both supported request paths on the same build. No storage or HTTP.
import assert from 'node:assert/strict'
import { createRequestFactories } from '@akariworks/reserve/adapter'
import { prepareSeriesRequest } from '@akariworks/reserve/series-support'

console.log('definitions,mode,median_us_per_request')
for (const size of [0, 20, 100]) {
  const config = {
    constraints: { maxActivePerOwner: 2 },
    plugins: [{ name: 'clinic', policies: { booking: [{ code: 'test', allows: () => true }] } }],
    definitions: size ? Array.from({ length: size }, (_, i) => ({
      id: 's' + i, version: 1,
      steps: [{ key: 'dr', serviceId: 'visit', resources: { anyOf: ['staff0', 'staff1'] } }],
    })) : undefined,
  }
  const input = { actor: 'customer', scope: 'clinic', offering: size ? 's0' : undefined }
  const { series } = createRequestFactories(config)
  const modes: { name: string; run: () => ReturnType<typeof prepareSeriesRequest>; times: number[] }[] = [
    { name: 'per-call', run: () => prepareSeriesRequest({ ...config, ...input }), times: [] },
    { name: 'shared', run: () => series(input), times: [] },
  ]
  const count = size ? 200 : 2000
  for (let round = -2; round < 11; round++) {
    for (const { run, times } of round % 2 ? [...modes].reverse() : modes) {
      const start = performance.now()
      for (let i = 0; i < count; i++) {
        const options = run().options()
        assert.equal(options.maxActivePerOwner, 2)
        assert.equal(options.offering?.id, input.offering)
      }
      if (round >= 0) times.push((performance.now() - start) * 1000 / count)
    }
  }
  for (const { name, times } of modes) {
    console.log([size, name, times.sort((a, b) => a - b)[5].toFixed(2)].join(','))
  }
}
