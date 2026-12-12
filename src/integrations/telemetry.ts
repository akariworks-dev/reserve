/** Structural subset of @opentelemetry/api. Hosts own provider setup, context
 * propagation and exporters. Avoid pulling a second SDK into their process. */
type Attributes = Record<string, string>
type Instruments = {
  meter: {
    createCounter(name: string): { add(value: number, attributes: Attributes): void }
    createHistogram(
      name: string,
      options: { unit: string },
    ): { record(value: number, attributes: Attributes): void }
  }
  tracer: {
    startSpan(name: string): {
      end(): void
      setAttribute(key: string, value: number): unknown
      setStatus(status: { code: 2 }): unknown
    }
  }
}

type Counts = Record<'dead' | 'delivered' | 'lost' | 'retried', number>
export type ReservationTelemetry = {
  start: (operation: string) => (status: number, counts?: Counts) => void
}

export function createReserveTelemetry({ meter, tracer }: Instruments): ReservationTelemetry {
  const operations = meter.createCounter('reserve.operations')
  const duration = meter.createHistogram('reserve.duration', { unit: 'ms' })
  const events = meter.createCounter('reserve.outbox.events')
  return {
    start(operation) {
      const started = performance.now()
      const span = tracer.startSpan('reserve.' + operation)
      return (status, counts) => {
        const labels = { operation, status: String(status) }
        try {
          span.setAttribute('reserve.status', status)
          if (status >= 500) {
            span.setStatus({ code: 2 })
          }
          operations.add(1, labels)
          duration.record(performance.now() - started, labels)
          if (counts) {
            for (const [outcome, count] of Object.entries(counts)) {
              if (count > 0) {
                events.add(count, { outcome })
              }
            }
          }
        } finally {
          span.end()
        }
      }
    },
  }
}

/** Instrumentation failures must not turn a committed write into an error. */
export function measure(telemetry: ReservationTelemetry | undefined, operation: string) {
  let finish: ReturnType<ReservationTelemetry['start']> | undefined
  try {
    finish = telemetry?.start(operation)
  } catch {
    /* optional instrumentation */
  }
  return (status: number, counts?: Counts) => {
    try {
      finish?.(status, counts)
    } catch {
      /* optional instrumentation */
    }
  }
}
