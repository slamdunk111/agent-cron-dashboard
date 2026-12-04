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
import json
import os
import re
import shlex
import subprocess
import sys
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


def log_dir() -> Path:
    """Preferred `../docs/handoff`; a sandbox that refuses that write falls back
    to the repo-local, gitignored `.omo/evidence/p7b-a/` (the fallback path is a
    recorded deviation, never a silent one)."""
    candidates = [Path(os.environ["P7B_LOG_DIR"])] if os.environ.get("P7B_LOG_DIR") else []
    candidates.append(HANDOFF)
    candidates.append(ROOT / ".omo" / "evidence" / "p7b-a")
    for candidate in candidates:
        try:
            candidate.mkdir(parents=True, exist_ok=True)
            probe = candidate / ".write-probe"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink()
            if candidate != HANDOFF:
                print(f"# log dir fallback={candidate} (preferred {HANDOFF} is not writable)")
            return candidate
        except OSError:
            continue
    raise SystemExit("no writable log directory")


def main(argv: list[str]) -> int:
    gate = argv[1] if len(argv) > 1 else ""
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
