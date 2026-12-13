import type { ReserveObserver } from './observability.js'

// Structural subset of an OpenTelemetry Meter. The host owns the provider and exporter.
type Labels = Record<string, string>
type Meter = {
  createCounter(name: string): { add(value: number, labels: Labels): void }
  createHistogram(
    name: string,
    options: { unit: string },
  ): { record(value: number, labels: Labels): void }
}

export function createReserveMetrics(meter: Meter): ReserveObserver {
  const calls = meter.createCounter('reserve.operations')
  const duration = meter.createHistogram('reserve.duration', { unit: 'ms' })
  const conflicts = meter.createCounter('reserve.conflicts')
  const deliveries = meter.createCounter('reserve.outbox.attempts')
  const deliveryDuration = meter.createHistogram('reserve.outbox.duration', { unit: 'ms' })
  return (event) => {
    if (event.kind === 'delivery') {
      const labels = { outcome: event.outcome }
      deliveries.add(1, labels)
      deliveryDuration.record(event.durationMs, labels)
      return
    }
    const { operation, outcome } = event
    const labels = { operation, outcome }
    calls.add(1, labels)
    duration.record(event.durationMs, labels)
    if (outcome === 'conflict') conflicts.add(1, { operation, reason: event.reason })
  }
}
