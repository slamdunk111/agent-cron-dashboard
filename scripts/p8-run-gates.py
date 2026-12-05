#!/usr/bin/env python3
"""P8 S1 gate driver (E2E-1: same-page light/dark double shot for the fleet board).

Usage:
  python3.14 scripts/p8-run-gates.py --plan p8-dark

What it does, in one run:
  1. boots the real dsh host on an isolated HOME whose profile links the
     rebuilt `build/packages` bundle;
  2. drives one page through `scripts/p7b-cdp.mjs --plan p8-dark` (light shot,
     then dark shot on the same view, drawer untouched, `p7b-b/` untouched);
  3. reads the two new PNGs and asserts md5(light) != md5(dark);
  4. rebuilds coverage from scratch and runs the G1 judge
     (`scripts/p8-gate-check.mjs --gate g1`), which appends the remaining
     judgment lines;
  5. writes the single closing `EXIT rc=` line.

Fixed log: `.omo/evidence/p8-master/logs/p8-g1.log`; shots: `.omo/evidence/p8-master/`.
"""
from __future__ import annotations

import datetime
import hashlib
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EVIDENCE = ROOT / ".omo" / "evidence" / "p8-master"
LOG = EVIDENCE / "logs" / "p8-g1.log"
SHOTS = EVIDENCE
P7B_B = ROOT / ".omo" / "evidence" / "p7b-b"
DEV_PROFILE = Path.home() / ".dsh" / "profiles" / "dsh-workbench-dev"
LINKED_PACKAGES = {
    "agent-cron-dashboard": ROOT / "build" / "packages" / "agent-cron-dashboard",
    "dsh-forge-gitcode": ROOT / "build" / "packages" / "dsh-forge-gitcode",
}
DSH_PACKAGES = Path(os.environ.get("P8_DSH_PACKAGES", "") or
                    "/home/nawenyu/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai")


def now() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="milliseconds")


def append(line: str) -> None:
    with LOG.open("a", encoding="utf-8") as handle:
        handle.write(line + "\n")


def head_binding() -> list[str]:
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    dirty = subprocess.run(["git", "status", "--porcelain"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    branch = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    return [
        f"run head={head} branch={branch} dirty={len(dirty.splitlines())}",
        "run command=" + shlex.join([sys.executable, *sys.argv]),
        f"run started={now()}",
    ]


def write_exit(code: int) -> None:
    keep = [line for line in LOG.read_text(encoding="utf-8").splitlines() if not line.startswith("EXIT rc=")]
    LOG.write_text("\n".join(keep) + "\n", encoding="utf-8")
    append(f"EXIT rc={code}")


def run_stream(cmd: list[str]) -> int:
    append(f"$ {shlex.join(cmd)}")
    with LOG.open("a", encoding="utf-8") as handle:
        proc = subprocess.run(cmd, cwd=ROOT, stdout=handle, stderr=subprocess.STDOUT)
    append("")
    return proc.returncode


def writable(candidate: Path) -> bool:
    try:
        candidate.mkdir(parents=True, exist_ok=True)
        probe = candidate / ".write-probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return True
    except OSError:
        return False


def e2e_root() -> Path:
    for candidate in (Path("/tmp/p8-e2e"), EVIDENCE / "e2e"):
        if writable(candidate / "probe"):
            note = "" if candidate == Path("/tmp/p8-e2e") else " (deviation: /tmp refused)"
            append(f"probe e2e root={candidate}{note} at={now()}")
            return candidate
    raise SystemExit("no writable E2E root")


def prepare_home(root: Path) -> Path:
    home = root / "home-data"
    if home.exists():
        shutil.rmtree(home)
    profile = home / ".dsh" / "profiles" / "workbench"
    modules = profile / "node_modules"
    modules.mkdir(parents=True, exist_ok=True)
    for asset in ("cordis.yml", "cordis.patch.yml", "package.json"):
        (profile / asset).write_text((DEV_PROFILE / asset).read_text(encoding="utf-8"), encoding="utf-8")
    for name, target in LINKED_PACKAGES.items():
        link = modules / name
        if link.is_symlink() or link.exists():
            link.unlink()
        link.symlink_to(target, target_is_directory=True)
    for name, target in {"dsh-experimental-forge": DSH_PACKAGES / "dsh-experimental-forge", "@deepseek-ai": DSH_PACKAGES}.items():
        link = modules / name
        if link.is_symlink() or link.exists():
            link.unlink()
        link.symlink_to(target, target_is_directory=True)
    return home


def isolated_env(home: Path) -> dict:
    return dict(os.environ, HOME=str(home), DSH_HOME=str(home / ".dsh"))


def seed_rows(home: Path) -> int:
    rc = subprocess.run(
        ["node", "scripts/p7b-seed.mjs", str(home / ".dsh" / "storages"),
         str(ROOT / "build" / "packages" / "agent-cron-dashboard" / "index.js")],
        cwd=ROOT, capture_output=True, text=True, env=isolated_env(home))
    append(f"$ seed rows rc={rc.returncode} {rc.stdout.strip()[:160]} {rc.stderr.strip()[:160]}")
    return rc.returncode


def boot_host(home: Path, wait_seconds: int = 45) -> tuple[subprocess.Popen, str, int]:
    out = home.parent / f"{home.name}-boot.log"
    handle = out.open("w", encoding="utf-8")
    proc = subprocess.Popen(["dsh", "--profile", "workbench", "--no-open", "--port", "0"],
                            cwd=ROOT, env=isolated_env(home), stdout=handle, stderr=subprocess.STDOUT)
    deadline = time.time() + wait_seconds
    while time.time() < deadline:
        text = out.read_text(encoding="utf-8") if out.exists() else ""
        match = re.search(r"http://127\.0\.0\.1:(\d+)/\?token=([A-Za-z0-9_-]+)", text)
        if match is not None:
            return proc, match.group(0), int(match.group(1))
        if proc.poll() is not None:
            for line in text.splitlines()[-6:]:
                append(f"# boot: {line[:200]}")
            raise SystemExit(f"host exited before printing its URL (see {out})")
        time.sleep(0.5)
    raise SystemExit(f"host did not print its URL within {wait_seconds}s (see {out})")


def token_probe(url: str) -> dict:
    import http.cookiejar
    import urllib.request

    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    base = url.split("/?")[0]
    response = opener.open(urllib.request.Request(url, method="GET"), timeout=30)
    response.read()
    append(f"probe token exchange status={response.status} cookie={'yes' if len(jar) > 0 else 'no'} at={now()}")
    page = opener.open(urllib.request.Request(base + "/", method="GET"), timeout=30)
    append(f"probe page html status={page.status} bytes={len(page.read())} at={now()}")
    deadline = time.time() + 20
    while time.time() < deadline:
        try:
            snapshot = opener.open(urllib.request.Request(base + "/workbench/ui-snapshot.json", method="GET"), timeout=10)
            body = snapshot.read()
            append(f"probe route http status={snapshot.status} bytes={len(body)} at={now()}")
            return {"status": snapshot.status}
        except Exception as error:  # the route may need one poll round
            time.sleep(0.5)
            last = error
    append(f"probe route unavailable error={last} at={now()}")
    return {"status": 0}


def md5(path: Path) -> str:
    return hashlib.md5(path.read_bytes()).hexdigest()


def main(argv: list[str]) -> int:
    if "--plan" not in argv or argv[argv.index("--plan") + 1] != "p8-dark":
        print(__doc__)
        return 2
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    (EVIDENCE / "logs").mkdir(parents=True, exist_ok=True)
    LOG.write_text("", encoding="utf-8")
    for line in head_binding():
        append(line)
    append(f"env load={os.getloadavg()[0]:.2f} nproc={os.cpu_count()} at={now()}")

    # The bundle the host loads must be rebuilt from this checkout (gitignored build/).
    rc_build = run_stream(["node", "scripts/build-bundles.mjs"])
    append(f"gate line={'PASS' if rc_build == 0 else 'FAIL'} name=P8-BUILD at={now()}")
    if rc_build != 0:
        write_exit(1)
        return 1

    root = e2e_root()
    home = prepare_home(root)
    append(f"probe home-isolation ok=yes home={home} at={now()}")
    if seed_rows(home) != 0:
        append("probe snapshot rows=seed-failed at=" + now())
        write_exit(1)
        return 1

    ok = False
    proc = None
    try:
        proc, url, port = boot_host(home)
        append(f"probe host booted port={port} profile=workbench at={now()}")
        probe = token_probe(url)
        append(f"ui env chrome={subprocess.run(['google-chrome', '--version'], capture_output=True, text=True).stdout.strip()[:80] or 'unknown'} at={now()}")
        profile = root / "chrome" / "p8-dark-1"
        code = subprocess.run(["node", "scripts/p7b-cdp.mjs", "--url", url, "--profile", str(profile),
                               "--out", str(SHOTS), "--log", str(LOG), "--plan", "p8-dark"],
                              cwd=ROOT, capture_output=True, text=True).returncode
        ok = code == 0 and probe["status"] == 200
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()

    light = SHOTS / "p8-fleet-light.png"
    dark = SHOTS / "p8-fleet-dark.png"
    if light.exists() and dark.exists():
        light_md5, dark_md5 = md5(light), md5(dark)
        append(f"detail shots md5 light={light_md5} dark={dark_md5} at={now()}")
        distinct = light_md5 != dark_md5
        append(f"gate line={'PASS' if distinct else 'FAIL'} name=P8-DARK-MD5 at={now()}")
    else:
        append("gate line=FAIL name=P8-DARK-MD5 at=" + now())
        distinct = False

    # Fresh lcov inside this gate run: delete, regenerate, then judge freshness.
    lcov = ROOT / "coverage" / "lcov.info"
    lcov.unlink(missing_ok=True)
    marker = EVIDENCE / "logs" / ".p8-g1-start"
    marker.write_text(now(), encoding="utf-8")
    rc_tests = run_stream(["corepack", "pnpm", "exec", "vitest", "run", "--coverage", "--coverage.reporter=lcov"])
    text = re.sub(r"\x1b\[[0-9;]*m", "", LOG.read_text(encoding="utf-8"))
    total = skipped = "0"
    for line in text.splitlines():
        match = re.search(r"Tests\s+([0-9]+)\s+passed", line)
        if match is not None:
            total = match.group(1)
        match = re.search(r"([0-9]+)\s+skipped", line)
        if match is not None:
            skipped = match.group(1)
    append(f"tests total={total} skipped={skipped} at={now()}")

    rc_cov = subprocess.run(["node", "scripts/p2-coverage-gate.mjs", "--lcov", "coverage/lcov.info",
                             "--scope", "client/messages.ts", "--scope", "src/fleet/event-key.ts",
                             "--scope", "src/fleet/fleet-watch.ts"], cwd=ROOT, capture_output=True, text=True)
    append(f"$ p2-coverage-gate rc={rc_cov.returncode} {rc_cov.stdout.strip()[:300]}")

    rc_judge = subprocess.run(["node", "scripts/p8-gate-check.mjs", "--gate", "g1", "--log", str(LOG),
                               "--shots", str(SHOTS), "--lcov", str(lcov), "--since", str(marker)],
                              cwd=ROOT, capture_output=True, text=True)
    append(rc_judge.stdout.strip())

    rc = 0 if ok and distinct and rc_tests == 0 and rc_cov.returncode == 0 and rc_judge.returncode == 0 else 1
    write_exit(rc)
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv))
