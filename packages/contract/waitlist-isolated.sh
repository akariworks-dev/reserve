#!/usr/bin/env bash
# Run from a standalone Linux consumer with the benchmark files in contract/.
set -euo pipefail
minutes=${1:-1}
[[ $minutes =~ ^[1-9][0-9]{0,3}$ ]] && (( minutes <= 1440 )) || { echo "Expected 1 to 1440 minutes" >&2; exit 2; }
pg_version=${RESERVE_PG_VERSION-19}
[[ $pg_version =~ ^(16|17|18|19)([.][0-9]+)?$ ]] || { echo "Expected PostgreSQL 16 through 19 with an optional minor version" >&2; exit 2; }
cd "$(dirname "$0")/.."
[[ -d node_modules && -f contract/waitlist-integrity.sql ]]
mkdir -p results
exec 9>results/lock
flock -n 9 || { echo "Another test is running" >&2; exit 1; }
run="results/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir "$run"
engine=(docker)
if (( EUID != 0 )); then engine=(sudo -n docker); fi
root=$("${engine[@]}" info --format '{{.DockerRootDir}}')
available=$(df -Pk "$root" | awk 'END {print $4}')
(( available >= 10485760 )) || { echo "Need at least 10 GiB free" >&2; exit 1; }
node_image=node:24-bookworm-slim
pg_image="postgres:$pg_version-alpine"
"${engine[@]}" image inspect --format '{{.Id}}' "$node_image" "$pg_image" > "$run/images"
db=
client=
cleanup() {
  if [[ -n $client ]]; then "${engine[@]}" rm -fv "$client" >/dev/null; fi
  if [[ -n $db ]]; then "${engine[@]}" rm -fv "$db" >/dev/null; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
# Only these two containers share loopback. No routable network or host port.
db=$("${engine[@]}" run -d --network none --memory 288m --name reserve-bench-db \
  -e POSTGRES_DB=reserve_contract -e POSTGRES_PASSWORD=fixture "$pg_image" \
  -c listen_addresses=127.0.0.1 -c shared_buffers=48MB -c max_connections=30 \
  -c work_mem=1MB -c track_wal_io_timing=on -c track_io_timing=on)
for i in {1..60}; do
  if "${engine[@]}" exec "$db" pg_isready -q -h 127.0.0.1 -U postgres -d reserve_contract; then break; fi
  sleep 1
done
"${engine[@]}" exec "$db" pg_isready -h 127.0.0.1 -U postgres -d reserve_contract
client=$("${engine[@]}" create --network "container:$db" --name reserve-bench-worker \
  --memory 320m --user "$(id -u):$(id -g)" --read-only --cap-drop ALL \
  -v "$PWD:/app:ro" -w /app \
  -e RESERVE_TEST_PG=postgres://postgres:fixture@127.0.0.1:5432/reserve_contract \
  -e RESERVE_PROCESSES=1 -e RESERVE_QUEUES=4 -e RESERVE_RACE_INTERVAL_MS=2000 \
  -e RESERVE_WINDOW_SECONDS=60 -e RESERVE_WINDOWS="$minutes" \
  "$node_image" node contract/waitlist-soak.ts --wal)
timeout "$(( minutes * 65 + 120 ))" "${engine[@]}" start -a "$client" > "$run/windows.jsonl"
scopes=$("${engine[@]}" run --rm --network none --read-only --cap-drop ALL \
  -v "$PWD/$run:/results:ro" "$node_image" node -e '
  const rows = require("node:fs").readFileSync("/results/windows.jsonl","utf8").trim().split("\n").map(line => JSON.parse(line))
  if (rows.length !== Number(process.argv[1]) || rows.some((r,i) =>
    r.window !== i+1 || r.queues !== 4 || !(r.races > 0) || r.postgres.settings.fsync !== "on" ||
    r.postgres.settings.synchronous_commit !== "on")) throw Error("Incomplete or unexpected run")
  console.log(1 + rows.reduce((total,row) => total + row.races, 0))
' "$minutes")
"${engine[@]}" exec -i "$db" psql -XAt -U postgres -d reserve_contract \
  -v ON_ERROR_STOP=1 -v scopes="$scopes" -v queues=4 \
  < contract/waitlist-integrity.sql > "$run/discrepancies"
[[ ! -s "$run/discrepancies" ]] || { cat "$run/discrepancies" >&2; exit 1; }
echo "PASS $run minutes=$minutes measured_calls=$(( (scopes - 1) * 64 ))" | tee "$run/status"
