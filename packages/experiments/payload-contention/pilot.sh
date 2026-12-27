#!/usr/bin/env bash
# Synthetic, isolated Reserve benchmark. Use a disposable Linux Docker host.
set -euo pipefail
umask 077
usage() { echo 'Usage: bash pilot.sh [smoke|full|2..128] [2|1|4|8|compare] [19|16] [new directory]' >&2; exit 2; }
[[ $# -le 4 ]] || usage
case ${1:-smoke} in
  smoke) rounds=1 ;;
  full) rounds=32; if [[ ${2:-} == compare ]]; then rounds=24; fi ;;
  *) [[ $1 =~ ^([2-9]|[1-9][0-9]|1[01][0-9]|12[0-8])$ ]] || usage; rounds=$1 ;;
esac
pool=${2:-2}
case $pool in 1|2|4|8|compare) ;; *) usage ;; esac
node=node@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
case ${3:-19} in
  19) postgres=postgres@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8 ;;
  16) postgres=postgres@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93 ;;
  *) usage ;;
esac
base=$(cd "$(dirname "$0")" && pwd -P)
(cd "$base" && sha256sum --quiet -c SHA256SUMS)
docker info --format '{{.OSType}}' | grep -qx linux || { echo 'Linux Docker is required.' >&2; exit 1; }
if [[ $# -ge 4 ]]; then
  mkdir -- "$4"
  out=$(cd -- "$4" && pwd -P)
else
  out=$(mktemp -d "$PWD/reserve-results-XXXXXX")
fi
echo "Results in $out"
cd "$base"
printf '%s\n' "$node" "$postgres" > "$out/images.txt"
containers=()
deps=
cleanup() {
  local id
  for id in "${containers[@]}"; do
    docker rm -fv "$id" >/dev/null || echo "Check test container $id" >&2
  done
  if [[ -n $deps ]]; then docker volume rm "$deps" >/dev/null || echo "Check test volume $deps" >&2; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
common=(--cap-drop=ALL --security-opt no-new-privileges -w /app)
# Normalize owner IDs for private files copied from non-root Linux hosts.
# The containers have no DAC_OVERRIDE capability.
stage() {
  local id=$1
  shift
  tar --owner=0 --group=0 --numeric-owner -cf - "$@" | docker cp - "$id:/app/"
}
start() {
  docker start -a "$1"
  test "$(docker inspect --format '{{.State.ExitCode}}' "$1")" = 0
}

# The npm container can access the registry. It gets just two pinned manifests,
# never project code or a host .npmrc. No install hooks are executed.
echo 'Installing locked dependencies'
deps=$(docker volume create)
ca=()
if [[ -n ${PILOT_NPM_CA:-} ]]; then
  test -r "$PILOT_NPM_CA"
  ca=(-e NODE_EXTRA_CA_CERTS=/tmp/registry-ca.pem)
fi
setup=$(docker create "${common[@]}" "${ca[@]}" -v "$deps:/app/node_modules" "$node" \
  npm ci --no-fund --no-audit --ignore-scripts --fetch-retries=2)
containers+=("$setup")
stage "$setup" package.json package-lock.json
if [[ -n ${PILOT_NPM_CA:-} ]]; then docker cp -L "$PILOT_NPM_CA" "$setup:/tmp/registry-ca.pem"; fi
start "$setup" > "$out/install.log"

echo 'Starting disposable PostgreSQL'
pg=$(docker create --network none -e POSTGRES_PASSWORD=local -e POSTGRES_DB=reserve_contract \
  "$postgres" -c logging_collector=on -c log_destination=jsonlog -c log_filename=pilot \
  -c log_rotation_size=0 -c log_rotation_age=0 -c log_lock_waits=on -c deadlock_timeout=10ms \
  -c track_wal_io_timing=on -c log_parameter_max_length=0 -c log_parameter_max_length_on_error=0)
containers+=("$pg")
docker start "$pg" >/dev/null
docker exec "$pg" sh -ec '
  for i in $(seq 1 100); do
    if pg_isready -h 127.0.0.1 -U postgres -d reserve_contract >/dev/null; then exit 0; fi
    sleep 1
  done
  exit 1'
logs=$(docker exec "$pg" psql -U postgres -d reserve_contract -XAt -v ON_ERROR_STOP=1 \
  -c "SELECT current_setting('data_directory') || '/' || pg_current_logfile('jsonlog')")
[[ $logs == */log/pilot.json ]] || { echo 'Missing JSON log.' >&2; exit 1; }

echo "Rounds $rounds · 4 processes · pool $pool"
worker=$(docker create "${common[@]}" --network "container:$pg" \
  -e RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract \
  -e PAYLOAD_TELEMETRY_DISABLED=true -e PILOT_POOL="$pool" -v "$deps:/app/node_modules:ro" \
  "$node" node bin/run.mjs "$rounds")
containers=("$worker" "${containers[@]}")
stage "$worker" bin updated COMMIT package.json
start "$worker" | sed -n 's/^PILOT //p' > "$out/samples.jsonl"
test -s "$out/samples.jsonl"
docker exec --user postgres "$pg" chmod 644 "$logs"
docker stop -t 45 "$pg" >/dev/null
test "$(docker inspect --format '{{.State.ExitCode}}' "$pg")" = 0
echo 'Reconciling client measurements with PostgreSQL lock logs'
report=$(docker create "${common[@]}" --network none "$node" sh -ec 'node bin/locks.mjs && node bin/report.mjs')
containers+=("$report")
stage "$report" bin -C "$out" samples.jsonl
docker cp "$pg:$logs" - | docker cp - "$report:/app/"
start "$report"
for f in data.jsonl summary.json summary.csv report.html; do docker cp "$report:/app/$f" "$out/"; done
(cd "$out" && sha256sum data.jsonl summary.json summary.csv report.html samples.jsonl images.txt > SHA256SUMS)
echo "Validated results in $out/report.html"
