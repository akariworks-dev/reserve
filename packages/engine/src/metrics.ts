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

// Payload can only confirm that its commit call returned. A host-owned
// callback returning or failing says nothing about the enclosing transaction.
type TransactionStatus = 'committed' | 'rolled_back' | 'unknown' | 'not_started' | 'commit_returned' | 'returned' | 'failed'

export function createTransactionMetrics(meter: Pick<Meter, 'createCounter'>) {
  const transactions = meter.createCounter('reserve.transactions')
  return ({ status }: { status: TransactionStatus }) => {
    if (status === 'returned' || status === 'failed') return
    transactions.add(1, { status })
  }
}

export function createReserveMetrics(meter: Meter): ReserveObserver {
  const calls = meter.createCounter('reserve.operations')
  const duration = meter.createHistogram('reserve.duration', { unit: 'ms' })
  const candidates = meter.createHistogram('reserve.query.candidates', { unit: '1' })
  const evaluations = meter.createHistogram('reserve.query.evaluations', { unit: '1' })
  const scans = meter.createHistogram('reserve.query.interval_scans', { unit: '1' })
  const indexRows = meter.createHistogram('reserve.planner.max_index_rows', { unit: '1' })
  const units = meter.createHistogram('reserve.planner.units', { unit: '1' })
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
    // A joined success can still roll back with its enclosing transaction.
    const labels = { operation, outcome, joined: String(event.joined) }
    calls.add(1, labels)
    duration.record(event.durationMs, labels)
    if (event.query) {
      const queryLabels = { operation, stop: event.query.stop }
      candidates.record(event.query.candidates, queryLabels)
      evaluations.record(event.query.evaluations, queryLabels)
      scans.record(event.query.intervalScans ?? 0, queryLabels)
      if (event.query.kind === 'planner') {
        units.record(event.query.units, queryLabels)
        indexRows.record(event.query.maxIndexRows ?? 0, queryLabels)
      }
    }
    if (outcome === 'conflict') conflicts.add(1, { operation, reason: event.reason })
  }
}
