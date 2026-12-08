#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tag=fntv-mpv-v20260826_013404
file=mpv-package-20260825_173358.zip
sha=1d9f5fe6411e08710e2cdc5f76286ff2667bfa53acee6f0cfa8572ed5bb05c5b
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl --fail --location --retry 3 -o "$tmp/$file" "https://github.com/QiaoKes/fntv-mpv-config/releases/download/$tag/$file"
node -e 'const fs=require("node:fs"),c=require("node:crypto");if(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex")!==process.argv[2])process.exit(1)' "$tmp/$file" "$sha"
mkdir -p third_party/fntv-mpv
unzip -oq "$tmp/$file" -d third_party/fntv-mpv
test -d third_party/fntv-mpv/portable_config
if [[ "${RUNNER_OS:-}" = Windows ]]; then test -f third_party/fntv-mpv/mpv.exe; fi
