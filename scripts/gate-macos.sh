#!/usr/bin/env bash
# macOS leg of the release gate. The Linux container proves the package works
# on a clean Debian box; it says nothing about the machine most people actually
# install on. Both bugs found on 2026-12-12 were macOS-only: pnpm 11/12 parking
# tarball deps ("installed" but `node_modules/` empty) and `/tmp` being a
# symlink to `/private/tmp`, which made the entry-point check return 0 without
# running anything.
#
# Everything happens under one throwaway root: fake $HOME, own npm prefix, own
# cache. The real ~/.dsh is only measured, never written — if the numbers move,
# the leg fails.
#
# Usage: bash gate-macos.sh <pkg-dir> <tools-dir> [boot-seconds]
# Prints `mac ...` lines; exit 0 only when every line above is good.
set -uo pipefail

PKG_DIR=${1:?package dir with the tarballs}
TOOLS_DIR=${2:?dir with bootstrap.mjs and is-main.mjs}
BOOT_SECONDS=${3:-45}
BREW=/opt/homebrew/bin
ROOT="${TMPDIR:-/tmp}/acd-gate-mac"
REAL_HOME=$(eval echo "~$(id -un)")
PROFILE=gate
FAILED=0

say() { echo "mac $1"; }
bad() { echo "mac FAIL: $1"; FAILED=1; }
done_with() {
  rm -rf "$ROOT"
  if [ "$FAILED" -ne 0 ]; then
    echo "mac gate: FAIL"
    exit 1
  fi
  echo "mac gate: PASS"
  exit 0
}

real_count() { ls "$REAL_HOME/.dsh" 2>/dev/null | wc -l | tr -d ' '; }
real_stamp() { stat -f '%Sm' -t '%Y-%m-%dT%H:%M:%S' "$REAL_HOME/.dsh" 2>/dev/null; }

BEFORE_COUNT=$(real_count)
BEFORE_STAMP=$(real_stamp)

rm -rf "$ROOT"
mkdir -p "$ROOT/home" "$ROOT/npm" "$ROOT/cache" || { bad "cannot create $ROOT"; done_with; }

export HOME="$ROOT/home"
export npm_config_cache="$ROOT/cache"
export PATH="$ROOT/npm/bin:$BREW:/usr/bin:/bin:/usr/sbin:/sbin"

if ! command -v node >/dev/null 2>&1; then
  bad "no node on PATH (looked in $BREW); install Node 22+ first"
  done_with
fi
say "node: $(node -v)"

# dsh goes into the throwaway prefix, so the check also covers "npm i -g dsh"
# on a machine that has never had it.
if ! npm i -g --prefix "$ROOT/npm" @deepseek-ai/dsh@latest >"$ROOT/dsh-install.log" 2>&1; then
  bad "npm i -g @deepseek-ai/dsh failed (tail: $(tail -1 "$ROOT/dsh-install.log"))"
  done_with
fi
if ! dsh --version >"$ROOT/dsh-version.log" 2>&1; then
  bad "dsh --version failed after install"
  done_with
fi
say "dsh: $(tail -1 "$ROOT/dsh-version.log")"

node "$TOOLS_DIR/bootstrap.mjs" --profile "$PROFILE" --source "tarball:$PKG_DIR" --demo \
  >"$ROOT/install.log" 2>&1
INSTALL_STATUS=$?
cat "$ROOT/install.log"
if [ "$INSTALL_STATUS" -ne 0 ]; then
  bad "bootstrap exited $INSTALL_STATUS"
  done_with
fi

DUMP=$(dsh --profile "$PROFILE" --dump-config 2>&1)
ROWS=$(printf '%s\n' "$DUMP" | grep -cE 'name: (agent-cron-dashboard|dsh-forge-gitcode)')
say "install: rows=$ROWS"
if [ "$ROWS" -ne 2 ]; then
  bad "expected 2 plugin rows, saw $ROWS"
fi
for pkg in agent-cron-dashboard dsh-forge-gitcode; do
  if [ ! -f "$HOME/.dsh/profiles/$PROFILE/node_modules/$pkg/index.js" ]; then
    bad "$pkg has a row but no index.js on disk (pnpm parked it?)"
  fi
done

( dsh --profile "$PROFILE" web >"$ROOT/boot.log" 2>&1 & echo $! >"$ROOT/boot.pid" )
sleep "$BOOT_SECONDS"
pkill -f "dsh --profile $PROFILE web" >/dev/null 2>&1
kill "$(cat "$ROOT/boot.pid" 2>/dev/null)" >/dev/null 2>&1
sleep 1
if grep -q 'storage domains opened' "$ROOT/boot.log"; then
  say "boot: storage-ok"
else
  bad "boot log has no 'storage domains opened'"
fi
if grep -q 'poll platform=github' "$ROOT/boot.log"; then
  say "boot: poll-ran"
else
  bad "boot log has no 'poll platform=github'"
fi
# Rate limits are not failures: the gate reads anonymously on purpose.
say "boot: rate-limited-lines=$(grep -c 'rate-limited' "$ROOT/boot.log")"

# Remove with the pnpm that installed it; pnpm 12 on a pnpm 10 store refuses.
if [ -x "$HOME/.dsh/.tools/pnpm10/bin/pnpm" ]; then
  export PATH="$HOME/.dsh/.tools/pnpm10/bin:$PATH"
fi
dsh plugin --profile "$PROFILE" remove agent-cron-dashboard dsh-forge-gitcode \
  >"$ROOT/uninstall.log" 2>&1
UNINSTALL_STATUS=$?
TAIL_UNINSTALL=$(tail -1 "$ROOT/uninstall.log")
if [ "$UNINSTALL_STATUS" -ne 0 ]; then
  bad "dsh plugin remove exited $UNINSTALL_STATUS ($TAIL_UNINSTALL)"
fi
ROWS_AFTER=$(dsh --profile "$PROFILE" --dump-config 2>&1 | grep -cE 'name: (agent-cron-dashboard|dsh-forge-gitcode)')
NM_AFTER=$(ls "$HOME/.dsh/profiles/$PROFILE/node_modules" 2>/dev/null | wc -l | tr -d ' ')
say "uninstall: rows=$ROWS_AFTER nm=$NM_AFTER"
if [ "$ROWS_AFTER" -ne 0 ] || [ "$NM_AFTER" -ne 0 ]; then
  bad "uninstall left rows=$ROWS_AFTER, node_modules entries=$NM_AFTER"
fi

cd /
rm -rf "$ROOT"

AFTER_COUNT=$(real_count)
AFTER_STAMP=$(real_stamp)
say "residue: real-dsh-before=$BEFORE_COUNT after=$AFTER_COUNT"
if [ "$BEFORE_COUNT" = "$AFTER_COUNT" ] && [ "$BEFORE_STAMP" = "$AFTER_STAMP" ]; then
  say "residue: real-dsh-unchanged"
else
  bad "the real ~/.dsh moved ($BEFORE_COUNT/$BEFORE_STAMP -> $AFTER_COUNT/$AFTER_STAMP)"
fi
if pgrep -f "dsh --profile $PROFILE" >/dev/null 2>&1; then
  bad "a dsh process from the gate is still running"
fi

done_with
