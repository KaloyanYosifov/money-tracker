#!/usr/bin/env bash
# Runs e2e_macro.py in a headless LibreOffice with a temporary profile.
set -euo pipefail

SOFFICE="${SOFFICE:-/Applications/LibreOffice.app/Contents/MacOS/soffice}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
work="$(cd "$work" && pwd -P)"
pid=""

cleanup() {
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

mkdir -p "$work/profile/user/Scripts/python"
cp "$here"/*.py "$work/profile/user/Scripts/python/"

export MT_E2E_RESULT="$work/result.txt"
export MT_E2E_SCRIPTS="$work/profile/user/Scripts/python"
"$SOFFICE" --headless --norestore "-env:UserInstallation=file://$work/profile" \
  'vnd.sun.star.script:e2e_macro.py$run?language=Python&location=user' >"$work/log.txt" 2>&1 &
pid=$!

for _ in $(seq 120); do
  [ -f "$MT_E2E_RESULT" ] && break
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done

if [ ! -f "$MT_E2E_RESULT" ]; then
  echo "LibreOffice gave no result."
  cat "$work/log.txt"
  exit 1
fi
cat "$MT_E2E_RESULT"
[ "$(tail -n 1 "$MT_E2E_RESULT")" = "OK" ]
