#!/usr/bin/env bash
# Run from packages/experiments/architecture-rc3 on a built RC3 checkout.
set -euo pipefail
cd ../..
source_dir="$PWD"
case "$PWD" in */packages) ;; *) exit 1 ;; esac
lab=$(mktemp -d "${TMPDIR:-/tmp}/rc3-pack.XXXXXXXX")
echo "Temporary workspace $lab" >&2
mkdir -p "$lab/packages"
cp ../LICENSE "$lab/"
tar --exclude=node_modules --exclude=experiments --exclude=dist -cf - . | tar -xf - -C "$lab/packages"
cd "$lab/packages"
cp -a --reflink=auto "$source_dir/node_modules" node_modules
# Two markers stand in for generated files from a previous build.
printf '%s\n' 'export const retired = true' > sdk/removed-feature.js
printf '%s\n' 'export declare const retired: boolean' > sdk/removed-feature.d.ts
mkdir -p engine/dist
cp sdk/removed-feature.js engine/dist/
export npm_config_cache="$lab/cache" npm_config_offline=true
npm run build > "$lab/build.log" 2>&1 || { tail "$lab/build.log" >&2; exit 1; }
npm_execpath=$(realpath "$(command -v npm)") node pack-local.js > "$lab/pack.log"
test ! -f engine/dist/removed-feature.js
echo "engine/dist marker absent after build"
tar -tzf dist/akariworks-reserve-sdk-*.tgz | grep 'removed-feature'
