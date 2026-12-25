# Effect outbox experiment

This private experiment runs the existing Reserve outbox with Effect 4.2.2.
Only this directory depends on Effect. Build the Reserve packages first with
Node 26.13.1 or later. From this directory run

```sh
npm ci
npm test
npm run benchmark
```

Pass the configured host's `outbox.drainOutbox` to `worker` after checking that
the host has consumers. Run the returned effect in a supervised scope and
observe its exit. A rejected drain stops the worker. A batch that reports
individual failures completes normally. Reserve owns the delivery order,
leases and retry deadlines. Polls run sequentially with a delay after each
completed batch. The poll span records counts only.

Interruption signals cancellation and waits for the current drain to settle.
Handlers must bound their own I/O. A handler that ignores cancellation and
never returns can prevent shutdown. Keep the database open until the worker
has stopped. Reserve can still acknowledge a successful handler during shutdown.

The benchmark compares direct Promise calls and Effect polls against the
same empty memory store. Each round measures 1,000 sequential polls per path.
It alternates order and reports the median of nine rounds after one warm-up.
This measures polling overhead. It excludes startup, sleeps, network I/O and
database contention. Keep this integration experimental until measurements
with real deliveries justify its operational cost.
