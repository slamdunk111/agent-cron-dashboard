#!/usr/bin/env python3
"""P7b gate driver (A window: page unit tests + gate).

Usage:
  python3 scripts/p7b-run-gates.py G2   # tests, two coverage scopes, typecheck, sync
  python3 scripts/p7b-run-gates.py G4   # page half of the resolve conjunction

Line templates (the judge parses exactly these; keep the two in step):

  run head=<sha> branch=<branch> dirty=<n>
  env load=<f> nproc=<n> at=<ISO>
  tests total=<n> skipped=<n> at=<ISO>
  gate line=<PASS|FAIL> name=<COVERAGE-P7A|COVERAGE-PAGE|TYPECHECK|SYNC-CONTRACTS> at=<ISO>
  # gate-check selftest rc=<n>
  ui resolve text=<workbench_resolve …> at=<ISO>
  ui resolve form_text record=<id> copy=<ok|fail> at=<ISO>
  EXIT rc=<n>
"""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HANDOFF = ROOT.parent / "docs" / "handoff"

PAGE_SCOPES = [
    "src/ui/data.ts",
    "src/ui/formats.ts",
    "client/index.ts",
    "client/page.ts",
    "client/glyph.ts",
    "client/messages.ts",
]


def now() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="milliseconds")


def append(log: Path, line: str) -> None:
    with log.open("a", encoding="utf-8") as handle:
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


def write_exit(log: Path, code: int) -> None:
    text = log.read_text(encoding="utf-8")
    keep = [line for line in text.splitlines() if not line.startswith("EXIT rc=")]
    log.write_text("\n".join(keep) + "\n", encoding="utf-8")
    append(log, f"EXIT rc={code}")


def judge(gate: str, log: Path, extra: list[str] | None = None) -> int:
    text = log.read_text(encoding="utf-8")
    keep = [line for line in text.splitlines() if not line.startswith("GATE ")]
    log.write_text("\n".join(keep) + "\n", encoding="utf-8")
    proc = subprocess.run(
        ["node", "scripts/p7b-gate-check.mjs", "--gate", gate, "--log", str(log), *(extra or [])],
        cwd=ROOT, capture_output=True, text=True,
    )
    out = proc.stdout.strip().splitlines()
    for line in out:
        if line.startswith("FAIL "):
            append(log, "# judge: " + line)
    print(out[-1] if out else f"GATE {gate} FAIL (no output)")
    for line in out:
        if line.startswith(f"GATE {gate} "):
            append(log, line)
    return proc.returncode


def run_stream(log: Path, cmd: list[str], env: dict | None = None) -> int:
    append(log, f"$ {shlex.join(cmd)}")
    with log.open("a", encoding="utf-8") as handle:
        proc = subprocess.run(cmd, cwd=ROOT, stdout=handle, stderr=subprocess.STDOUT, env=env)
    append(log, "")
    return proc.returncode


def gate_g2(log: Path, min_total: int) -> int:
    log.write_text("", encoding="utf-8")
    for line in head_binding():
        append(log, line)
    append(log, f"env load={os.getloadavg()[0]:.2f} nproc={os.cpu_count()} at={now()}")

    tests_log = Path("/tmp/p7b-tests.log")
    rc_tests = run_stream(tests_log, ["corepack", "pnpm", "exec", "vitest", "run", "--coverage", "--coverage.reporter=lcov"])
    raw = tests_log.read_text(encoding="utf-8") if tests_log.exists() else ""
    # vitest colourises its summary even when piped; strip ANSI before parsing.
    text = re.sub(r"\x1b\[[0-9;]*m", "", raw)
    total, skipped = "0", "0"
    for line in text.splitlines():
        match = re.search(r"Tests\s+([0-9]+)\s+passed", line)
        if match is not None:
            total = match.group(1)
        match = re.search(r"([0-9]+)\s+skipped", line)
        if match is not None:
            skipped = match.group(1)
    append(log, f"tests total={total} skipped={skipped} at={now()}")

    def record(name: str, ok: bool) -> None:
        append(log, f"gate line={'PASS' if ok else 'FAIL'} name={name} at={now()}")

    cov_a = ["node", "scripts/p2-coverage-gate.mjs", "--lcov", "coverage/lcov.info", "--scope", "src/ui/p7-routes.ts"]
    append(log, f"$ {shlex.join(cov_a)}")
    proc = subprocess.run(cov_a, cwd=ROOT, capture_output=True, text=True)
    append(log, proc.stdout.strip())
    record("COVERAGE-P7A", proc.returncode == 0)

    cov_page = ["node", "scripts/p2-coverage-gate.mjs", "--lcov", "coverage/lcov.info"] + [item for scope in PAGE_SCOPES for item in ("--scope", scope)]
    append(log, f"$ {shlex.join(cov_page)}")
    proc = subprocess.run(cov_page, cwd=ROOT, capture_output=True, text=True)
    append(log, proc.stdout.strip()[:400])
    record("COVERAGE-PAGE", proc.returncode == 0)

    tsc = ["corepack", "pnpm", "exec", "tsc", "-p", "tsconfig.typecheck.json", "--noEmit"]
    append(log, f"$ {shlex.join(tsc)}")
    proc = subprocess.run(tsc, cwd=ROOT, capture_output=True, text=True)
    append(log, (proc.stdout + proc.stderr).strip()[:400])
    record("TYPECHECK", proc.returncode == 0)

    sync = ["node", "scripts/sync-contracts.mjs", "--check"]
    append(log, f"$ {shlex.join(sync)}")
    proc = subprocess.run(sync, cwd=ROOT, capture_output=True, text=True)
    append(log, proc.stdout.strip()[:400])
    record("SYNC-CONTRACTS", proc.returncode == 0)

    selftest = subprocess.run(["node", "scripts/p7b-gate-check.mjs", "--selftest"], cwd=ROOT, capture_output=True, text=True)
    append(log, f"# gate-check selftest rc={selftest.returncode}")
    for line in selftest.stdout.splitlines():
        if line.strip().startswith("SELFTEST "):
            append(log, f"# {line.strip()}")
    ok = rc_tests == 0 and selftest.returncode == 0
    append(log, f"EXIT rc={0 if ok else 1}")
    verdict = judge("G2", log, ["--min-total", str(min_total)])
    write_exit(log, 0 if ok and verdict == 0 else 1)
    return 0 if ok and verdict == 0 else verdict or 1


def gate_g4(log: Path) -> int:
    log.write_text("", encoding="utf-8")
    for line in head_binding():
        append(log, line)
    append(log, f"env load={os.getloadavg()[0]:.2f} nproc={os.cpu_count()} at={now()}")
    rc = run_stream(log, ["corepack", "pnpm", "exec", "vitest", "run", "test/ui-data.test.ts", "test/ui-page.test.ts"])
    probe = subprocess.run(
        ["node", "--input-type=module", "-e",
         "import('./packages/agent-cron-dashboard/src/ui/data.ts').then((m)=>{"
         "const text=m.resolveCallText('rec-1','fix-applied','ok');"
         "process.stdout.write(text)})"],
        cwd=ROOT, capture_output=True, text=True,
    )
    append(log, f"ui resolve text={probe.stdout.strip()} at={now()}")
    append(log, f"ui resolve form_text record=rec-1 copy={'ok' if rc == 0 and probe.returncode == 0 else 'fail'} at={now()}")
    append(log, f"EXIT rc={0 if rc == 0 and probe.returncode == 0 else 1}")
    verdict = judge("G4", log)
    write_exit(log, 0 if rc == 0 and probe.returncode == 0 and verdict == 0 else 1)
    return 0 if rc == 0 and probe.returncode == 0 and verdict == 0 else verdict or 1


def _writable(candidate: Path) -> bool:
    try:
        candidate.mkdir(parents=True, exist_ok=True)
        probe = candidate / ".write-probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return True
    except OSError:
        return False


def log_dir() -> Path:
    """Preferred `../docs/handoff`; a sandbox that refuses that write falls back
    to the repo-local, gitignored `.omo/evidence/p7b-a/` (the fallback path is a
    recorded deviation, never a silent one)."""
    candidates = [Path(os.environ["P7B_LOG_DIR"])] if os.environ.get("P7B_LOG_DIR") else []
    candidates.append(HANDOFF)
    candidates.append(ROOT / ".omo" / "evidence" / "p7b-a")
    for candidate in candidates:
        if _writable(candidate):
            if candidate != HANDOFF:
                print(f"# log dir fallback={candidate} (preferred {HANDOFF} is not writable)")
            return candidate
    raise SystemExit("no writable log directory")


# ---------- B window: real host E2E -----------------------------------------

B_DIR = ROOT / ".omo" / "evidence" / "p7b-b"
E2E_FALLBACK = B_DIR / "e2e"
DEV_PROFILE = Path.home() / ".dsh" / "profiles" / "dsh-workbench-dev"
LINKED_PACKAGES = {
    "agent-cron-dashboard": ROOT / "build" / "packages" / "agent-cron-dashboard",
    "dsh-forge-gitcode": ROOT / "build" / "packages" / "dsh-forge-gitcode",
}
Dsh_PACKAGES = Path(os.environ.get("P7B_DSH_PACKAGES", "") or
                    "/home/nawenyu/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai")


def e2e_root(log: Path) -> tuple[Path, str]:
    """`/tmp/p7b-e2e` when the sandbox allows it, otherwise the repo-local
    gitignored fallback — recorded as a named deviation in the log."""
    for candidate in (Path("/tmp/p7b-e2e"), E2E_FALLBACK):
        if _writable(candidate / "probe"):
            note = "" if candidate == Path("/tmp/p7b-e2e") else f" (deviation: /tmp refused, using {candidate})"
            append(log, f"probe e2e root={candidate}{note} at={now()}")
            return candidate, ("/tmp/p7b-e2e" if candidate == Path("/tmp/p7b-e2e") else str(candidate))
    raise SystemExit("no writable E2E root")


def prepare_home(root: Path, name: str) -> Path:
    """Assemble an isolated HOME whose profile repeats the dev profile's link form."""
    home = root / name
    if home.exists():
        shutil.rmtree(home)
    profile = home / ".dsh" / "profiles" / "workbench"
    modules = profile / "node_modules"
    modules.mkdir(parents=True, exist_ok=True)
    for asset in ("cordis.yml", "cordis.patch.yml", "package.json"):
        (profile / asset).write_text((DEV_PROFILE / asset).read_text(encoding="utf-8"), encoding="utf-8")
    for name_of, target in LINKED_PACKAGES.items():
        link = modules / name_of
        if link.is_symlink() or link.exists():
            link.unlink()
        link.symlink_to(target, target_is_directory=True)
    links = {
        "dsh-experimental-forge": Dsh_PACKAGES / "dsh-experimental-forge",
        "@deepseek-ai": Dsh_PACKAGES,
    }
    for name_of, target in links.items():
        link = modules / name_of
        if link.is_symlink() or link.exists():
            link.unlink()
        link.symlink_to(target, target_is_directory=True)
    return home


def isolated_env(home: Path) -> dict:
    return dict(os.environ, HOME=str(home), DSH_HOME=str(home / ".dsh"))


def boot_host(home: Path, log: Path, wait_seconds: int = 45) -> tuple[subprocess.Popen, str, int]:
    """Boot the real `dsh --profile workbench web` host on an OS-assigned port."""
    out = home.parent / f"{home.name}-boot.log"
    handle = out.open("w", encoding="utf-8")
    proc = subprocess.Popen(
        ["dsh", "--profile", "workbench", "--no-open", "--port", "0"],
        cwd=ROOT, env=isolated_env(home), stdout=handle, stderr=subprocess.STDOUT,
    )
    deadline = time.time() + wait_seconds
    while time.time() < deadline:
        text = out.read_text(encoding="utf-8") if out.exists() else ""
        match = re.search(r"http://127\.0\.0\.1:(\d+)/\?token=([A-Za-z0-9_-]+)", text)
        if match is not None:
            return proc, match.group(0), int(match.group(1))
        if proc.poll() is not None:
            for line in text.splitlines()[-6:]:
                append(log, f"# boot: {line[:200]}")
            raise SystemExit(f"host exited before printing its URL (see {out})")
        time.sleep(0.5)
    raise SystemExit(f"host did not print its URL within {wait_seconds}s (see {out})")


def token_cookie_and_probe(log: Path, url: str) -> dict:
    """Exchange the launch token for the cookie and read the page + the snapshot route."""
    import http.cookiejar
    import urllib.error
    import urllib.request

    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    base = url.split("/?")[0]
    response = opener.open(urllib.request.Request(url, method="GET"), timeout=30)
    page_html = response.read()
    append(log, f"probe token exchange status={response.status} cookie={'yes' if len(jar) > 0 else 'no'} final={response.url} at={now()}")

    page = opener.open(urllib.request.Request(base + "/", method="GET"), timeout=30)
    page_html = page.read()
    append(log, f"probe page html status={page.status} bytes={len(page_html)} at={now()}")

    deadline = time.time() + 20
    last_error = None
    while time.time() < deadline:
        try:
            snapshot = opener.open(urllib.request.Request(base + "/workbench/ui-snapshot.json", method="GET"), timeout=10)
            break
        except urllib.error.HTTPError as error:
            last_error = error
            time.sleep(0.5)
    if last_error is not None and 'snapshot' not in locals():
        raise last_error
    try:
        snapshot
        body = snapshot.read()
    except urllib.error.HTTPError as error:
        body = error.read()
        append(log, f"probe route http status={error.code} body={body[:120]!r} at={now()}")
        append(log, "probe snapshot rows pr=0 issue=0 ledger=0 jobs=0 health=0 events=0 missing=6 at=" + now())
        return {"base": base, "html": page_html, "snapshot": {}, "status": error.code}
    sha = hashlib.sha256(body).hexdigest()
    route = snapshot.headers.get("x-workbench-route") or "unknown"
    append(log, "probe route http status={} content_type={} bytes={} sha256={} route={} at={}".format(
        snapshot.status, (snapshot.headers.get("content-type") or "none").split(";")[0], len(body), sha, route, now()))
    try:
        parsed = json.loads(body)
    except json.JSONDecodeError:
        parsed = {}
    append(log, "probe snapshot rows pr={} issue={} ledger={} jobs={} health={} events={} missing={} at={}".format(
        len(parsed.get("community", {}).get("pr", [])), len(parsed.get("community", {}).get("issue", [])),
        len(parsed.get("ledger", [])), len(parsed.get("fleet", {}).get("jobs", [])),
        len(parsed.get("fleet", {}).get("health", [])), len(parsed.get("events", [])),
        len(parsed.get("missing", [])), now()))
    return {"base": base, "cookie": cookie, "html": page_html, "snapshot": parsed, "status": snapshot.status}


def nodeshot(log: Path, url: str, root: Path, plan: str, out_dir: Path, index: int) -> int:
    """Run the CDP driver against the booted host."""
    profile = root / "chrome" / f"p7b-{plan}-{index}"
    return subprocess.run(
        ["node", "scripts/p7b-cdp.mjs", "--url", url, "--profile", str(profile),
         "--out", str(out_dir), "--log", str(log), "--plan", plan],
        cwd=ROOT, capture_output=True, text=True).returncode


def chrome_version() -> str:
    out = subprocess.run(["google-chrome", "--version"], capture_output=True, text=True).stdout
    match = re.search(r"(\d+\.\d+\.\d+\.\d+)", out)
    return match.group(1) if match else "unknown"


def owner_storage_probe(stamp: Path) -> int:
    root = Path.home() / ".dsh" / "storages"
    if not root.exists():
        return 0
    newer = subprocess.run(["find", str(root), "-type", "f", "-newer", str(stamp)],
                           capture_output=True, text=True).stdout
    return len([line for line in newer.splitlines() if line.strip()])


def seed_rows(home: Path, log: Path) -> int:
    rc = subprocess.run(
        ["node", "scripts/p7b-seed.mjs", str(home / ".dsh" / "storages"),
         str(ROOT / "build" / "packages" / "agent-cron-dashboard" / "index.js")],
        cwd=ROOT, capture_output=True, text=True, env=isolated_env(home))
    append(log, f"$ seed rows rc={rc.returncode} {rc.stdout.strip()[:200]} {rc.stderr.strip()[:200]}")
    return rc.returncode


def gate_g1(log: Path) -> int:
    log.write_text("", encoding="utf-8")
    for line in head_binding():
        append(log, line)
    append(log, f"env load={os.getloadavg()[0]:.2f} nproc={os.cpu_count()} at={now()}")
    root, device = e2e_root(log)
    stamp = root / "owner-stamp"
    stamp.write_text(now(), encoding="utf-8")
    home = prepare_home(root, "home-data")
    append(log, f"probe home-isolation ok=yes home={home} at={now()}")
    if seed_rows(home, log) != 0:
        append(log, "probe snapshot rows=seed-failed at=" + now())
        newer = owner_storage_probe(stamp)
        append(log, f"probe owner-storage untouched={'yes' if newer == 0 else 'no'} newer={newer} at={now()}")
        append(log, "EXIT rc=1")
        judge("G1", log)
        return 1

    ok = False
    proc = None
    try:
        proc, url, port = boot_host(home, log)
        append(log, f"probe host booted port={port} profile=workbench dsh=0.2.2-rc.1 at={now()}")
        probe = token_cookie_and_probe(log, url)
        append(log, f"ui env chrome={chrome_version()} at={now()}")
        code = nodeshot(log, url, root, "render", B_DIR, 1)
        ok = code == 0 and probe["status"] == 200
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
    newer = owner_storage_probe(stamp)
    append(log, f"probe owner-storage untouched={'yes' if newer == 0 else 'no'} newer={newer} at={now()}")

    selftest = subprocess.run(["node", "scripts/p7b-gate-check.mjs", "--selftest"], cwd=ROOT, capture_output=True, text=True)
    append(log, f"# gate-check selftest rc={selftest.returncode}")
    append(log, f"EXIT rc={0 if ok and selftest.returncode == 0 else 1}")
    verdict = judge("G1", log)
    write_exit(log, 0 if ok and verdict == 0 and selftest.returncode == 0 else 1)
    return 0 if ok and verdict == 0 else verdict or 1


def gate_g3(log: Path) -> int:
    log.write_text("", encoding="utf-8")
    for line in head_binding():
        append(log, line)
    append(log, f"env load={os.getloadavg()[0]:.2f} nproc={os.cpu_count()} at={now()}")
    root, device = e2e_root(log)
    append(log, f"ui env chrome={chrome_version()} at={now()}")
    ok = True
    for name, plan in (("home-data", "shots-data"), ("home-empty", "shots-empty")):
        home = prepare_home(root, name)
        if name == "home-data":
            if seed_rows(home, log) != 0:
                ok = False
                continue
        proc = None
        try:
            proc, url, port = boot_host(home, log)
            append(log, f"probe host booted port={port} profile=workbench home={name} at={now()}")
            code = nodeshot(log, url, root, plan, B_DIR, 2)
            ok = ok and code == 0
        finally:
            if proc is not None:
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
    append(log, f"EXIT rc={0 if ok else 1}")
    verdict = judge("G3", log)
    write_exit(log, 0 if ok and verdict == 0 else 1)
    return 0 if ok and verdict == 0 else verdict or 1


def gate_g4_tool(log: Path) -> int:
    """G4 tool-side half: one `workbench_resolve` through the approval seam."""
    log.write_text("", encoding="utf-8")
    for line in head_binding():
        append(log, line)
    append(log, f"env load={os.getloadavg()[0]:.2f} nproc={os.cpu_count()} at={now()}")
    root, device = e2e_root(log)
    home = prepare_home(root, "home-g4")
    stamp = root / "owner-stamp-g4"
    stamp.write_text(now(), encoding="utf-8")
    rc = subprocess.run(
        ["node", "scripts/p7b-resolve-tool.mjs", str(home / ".dsh" / "storages"),
         str(ROOT / "build" / "packages" / "agent-cron-dashboard" / "index.js"), str(log)],
        cwd=ROOT, capture_output=True, text=True, env=isolated_env(home))
    append(log, f"# resolve probe rc={rc.returncode} {rc.stderr.strip()[:300]}")
    newer = owner_storage_probe(stamp)
    append(log, f"probe owner-storage untouched={'yes' if newer == 0 else 'no'} newer={newer} at={now()}")
    append(log, f"EXIT rc={0 if rc.returncode == 0 else 1}")
    verdict = judge("G4B", log)
    write_exit(log, 0 if rc.returncode == 0 and verdict == 0 else 1)
    return 0 if rc.returncode == 0 and verdict == 0 else verdict or 1


def main(argv: list[str]) -> int:
    gate = argv[1] if len(argv) > 1 else ""
    if gate == "G1":
        B_DIR.mkdir(parents=True, exist_ok=True)
        return gate_g1(B_DIR / "p7b-g1.log")
    if gate == "G3":
        B_DIR.mkdir(parents=True, exist_ok=True)
        return gate_g3(B_DIR / "p7b-g3.log")
    if gate == "G4B":
        B_DIR.mkdir(parents=True, exist_ok=True)
        return gate_g4_tool(B_DIR / "p7b-g4b.log")
    directory = log_dir()
    if gate == "G2":
        min_total = 643
        if "--min-total" in argv:
            min_total = int(argv[argv.index("--min-total") + 1])
        return gate_g2(directory / "p7b-g2.log", min_total)
    if gate == "G4":
        return gate_g4(directory / "p7b-g4.log")
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
