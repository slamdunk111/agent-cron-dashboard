#!/usr/bin/env python3
"""P8 S3④ E2E-3 driver: clean-profile install_bundle of the rebuilt bundles.

Usage:
  python3 scripts/p8-run-e2e-s3.py

What it does, in one run:
  1. binds the log head (`run head=<sha> branch=<br> dirty=<n>`) and asks
     `scripts/p8-gate-check.mjs --gate g3 --phase auth` for the P8-AUTH-S3 line
     (four fields + registered sha256 + the executed step `install` in scope);
  2. rebuilds `build/packages` from this checkout (`node scripts/build-bundles.mjs`);
  3. creates a clean isolated HOME whose profile names only the two shipped
     bundles (base + web) and no dependencies, with the store inside this
     sandbox's writable root and pnpm pinned to the cached 11.5.0 release;
  4. boots the real `dsh` web host on that HOME with a `--patch` overlay that
     mounts `scripts/p8-install-probe.mjs`; the probe calls the profile's
     `pluginManager.installBundle` for `build/packages/<name>` (both packages)
     and then `cordisInspect.query('host','Config','listConfigs')` for each;
  5. transcribes the probe into the log and lets `--phase final` append the
     install/inspect/freeze lines plus the single closing `EXIT rc=`.

Fixed log: `.omo/evidence/p8-master/logs/p8-g3.log`; probe state under
`.omo/evidence/p8-master/e2e-s3-<stamp>/probe.json`.
"""
from __future__ import annotations

import datetime
import json
import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EVIDENCE = ROOT / ".omo" / "evidence" / "p8-master"
LOG = EVIDENCE / "logs" / "p8-g3.log"
AUTH = EVIDENCE / "authorization-s3.json"
LEDGER = EVIDENCE / "台账.md"
PROBE_SCRIPT = ROOT / "scripts" / "p8-install-probe.mjs"


def now() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="milliseconds")


def append(line: str) -> None:
    with LOG.open("a", encoding="utf-8") as handle:
        handle.write(line + "\n")


def write_exit(code: int) -> None:
    keep = [line for line in LOG.read_text(encoding="utf-8").splitlines() if not line.startswith("EXIT rc=")]
    LOG.write_text("\n".join(keep) + "\n", encoding="utf-8")
    append(f"EXIT rc={code}")


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True).stdout.strip()


def run_logged(cmd: list[str], env: dict | None = None, timeout: int = 300) -> int:
    append(f"$ {shlex.join(cmd)}")
    proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, env=env, timeout=timeout)
    for line in (proc.stdout + proc.stderr).splitlines():
        append(line)
    return proc.returncode


def prepare_profile(e2e: Path) -> Path:
    home = e2e / "home-data"
    profile = home / ".dsh" / "profiles" / "p8s3"
    profile.mkdir(parents=True, exist_ok=True)
    (profile / "cordis.yml").write_text("[]\n", encoding="utf-8")
    (profile / "cordis.patch.yml").write_text("[]\n", encoding="utf-8")
    (profile / "package.json").write_text(
        json.dumps(
            {
                "name": "dsh-profile-p8s3",
                "private": True,
                "packageManager": "pnpm@11.5.0",
                "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"]}},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    # The store and the peer policy live in the profile settings file; both keep
    # every pnpm write inside the sandbox's writable root.
    (profile / "pnpm-workspace.yaml").write_text(
        f"storeDir: {e2e / 'pnpm-store'}\nautoInstallPeers: false\n", encoding="utf-8"
    )
    overlay = e2e / "probe-overlay.yml"
    overlay.write_text(
        f"- insert:\n    - id: p8-install-probe\n      name: {PROBE_SCRIPT}\n", encoding="utf-8"
    )
    return home, overlay


def main() -> int:
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    (EVIDENCE / "logs").mkdir(parents=True, exist_ok=True)
    LOG.write_text("", encoding="utf-8")

    head = git("rev-parse", "HEAD")
    branch = git("rev-parse", "--abbrev-ref", "HEAD")
    dirty = len([line for line in git("status", "--porcelain").splitlines() if line])
    append(f"run head={head} branch={branch} dirty={dirty}")
    append(f"run command={shlex.join([sys.executable, *sys.argv])}")
    append(f"run started={now()}")
    if dirty != 0:
        append("detail worktree dirty; the window requires a clean head")
        write_exit(1)
        return 1

    # 1. Authorization gate (first judgment line).
    rc_auth = run_logged(["node", "scripts/p8-gate-check.mjs", "--gate", "g3", "--phase", "auth", "--auth", str(AUTH), "--ledger", str(LEDGER), "--log", str(LOG)])
    if rc_auth != 0:
        write_exit(1)
        return 1

    # 2. Rebuild the bundle form this window installs.
    rc_build = run_logged(["node", "scripts/build-bundles.mjs"])
    append(f"detail build rc={rc_build} at={now()}")
    if rc_build != 0:
        write_exit(1)
        return 1

    # 3. Clean isolated profile (base + web only, no dependencies).
    e2e = EVIDENCE / f"e2e-s3-{datetime.datetime.now().strftime('%H%M%S')}"
    home, overlay = prepare_profile(e2e)
    probe_out = e2e / "probe.json"
    boot_log = e2e / "boot.log"
    append(f"probe e2e root={e2e} (deviation: /tmp outside writable root) at={now()}")
    append(f"probe profile bundles=@deepseek-ai/dsh-base,@deepseek-ai/dsh-web-app deps=0 at={now()}")

    env = dict(
        os.environ,
        HOME=str(home),
        DSH_HOME=str(home / ".dsh"),
        PNPM_HOME=str(home / ".local" / "share" / "pnpm"),
        npm_config_cache=str(e2e / "npm-cache"),
        P8_PROBE_OUT=str(probe_out),
        P8_BUILD_ROOT=str(ROOT / "build" / "packages"),
    )
    (home / ".local" / "share" / "pnpm").mkdir(parents=True, exist_ok=True)
    (e2e / "npm-cache").mkdir(parents=True, exist_ok=True)

    boot = subprocess.Popen(
        ["dsh", "--profile", "p8s3", "--patch", str(overlay), "--no-open", "--port", "0"],
        cwd=ROOT,
        env=env,
        stdout=boot_log.open("w", encoding="utf-8"),
        stderr=subprocess.STDOUT,
    )
    deadline = time.time() + 90
    ok = False
    while time.time() < deadline:
        if probe_out.exists():
            try:
                state = json.loads(probe_out.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                state = {}
            if state.get("stage") in ("done", "failed"):
                ok = state.get("stage") == "done" and state.get("ok") is True
                break
        if boot.poll() is not None:
            break
        time.sleep(1)
    if boot.poll() is None:
        boot.terminate()
        try:
            boot.wait(timeout=10)
        except subprocess.TimeoutExpired:
            boot.kill()
    url = ""
    if boot_log.exists():
        match = re.search(r"http://127\.0\.0\.1:(\d+)/\?token=", boot_log.read_text(encoding="utf-8", errors="ignore"))
        url = f"127.0.0.1:{match.group(1)}" if match else ""
    append(f"probe host booted {url} profile=p8s3 at={now()}")
    append(f"probe e2e result ok={'yes' if ok else 'no'} probe={probe_out.name} at={now()}")

    # 4. Final phase: transcribe the probe, freeze, judge, close.
    rc_final = run_logged(["node", "scripts/p8-gate-check.mjs", "--gate", "g3", "--phase", "final", "--auth", str(AUTH), "--ledger", str(LEDGER), "--log", str(LOG), "--probe", str(probe_out)])
    # The judge prints its PASS lines after it has closed the log; keep the log
    # file ending at its single EXIT rc= line.
    text = LOG.read_text(encoding="utf-8").splitlines()
    for index, line in enumerate(text):
        if line.startswith("EXIT rc="):
            LOG.write_text("\n".join(text[: index + 1]) + "\n", encoding="utf-8")
            break
    return rc_final


if __name__ == "__main__":
    sys.exit(main())
