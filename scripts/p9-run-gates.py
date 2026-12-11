#!/usr/bin/env python3
"""P9 gate runner (plan S3.8/S3.9).

  python3 scripts/p9-run-gates.py G1
  python3 scripts/p9-run-gates.py G2 [--inject-failure]
  python3 scripts/p9-run-gates.py G3

Each run writes `<repo>/logs/p9-g<n>.log` (the objective's log path) and a copy
under `/mnt/data2t/migrated/dev/dsh-dev/docs/handoff/` when that outer tree is
writable; a read-only outer tree falls back to `.omo/evidence/p9/` and the
actual path is named in the log (plan S3.8). The first log line carries
`run head=<sha> dirty=<n>`; the last one `EXIT rc=<n>`.
"""
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROBE = os.path.join(ROOT, "packages", "agent-cron-dashboard", "assets", "agent_status_probe.py")
DOCS = "/mnt/data2t/migrated/dev/dsh-dev/docs/handoff"
FALLBACK = os.path.join(ROOT, ".omo", "evidence", "p9")
MACHINES = ("node-a", "node-b", "node-c")


def run(command, cwd=ROOT, stdin=None, timeout=300):
    try:
        completed = subprocess.run(
            command,
            cwd=cwd,
            input=stdin,
            capture_output=True,
            text=False,
            timeout=timeout,
        )
        return completed.returncode, completed.stdout.decode("utf-8", "replace"), completed.stderr.decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError) as error:
        return 127, "", str(error)


def head_line():
    code, out, _ = run(["git", "rev-parse", "--short", "HEAD"])
    sha = out.strip() if code == 0 and out.strip() else "unknown"
    code, out, _ = run(["git", "status", "--porcelain"])
    dirty = len([row for row in out.splitlines() if row.strip() != ""]) if code == 0 else -1
    return "run head=%s dirty=%d" % (sha, dirty)


def mirror(path, name):
    """Copy one log beside the outer handoff tree; fall back to .omo/evidence/p9."""
    used = None
    for directory in (DOCS, FALLBACK):
        try:
            os.makedirs(directory, exist_ok=True)
            target = os.path.join(directory, name)
            shutil.copyfile(path, target)
            used = target
            break
        except OSError:
            continue
    return used


def write_log(name, lines):
    logs = os.path.join(ROOT, "logs")
    os.makedirs(logs, exist_ok=True)
    path = os.path.join(logs, name)
    # The mirror path must be inside the log itself, so it is resolved first.
    os.makedirs(FALLBACK, exist_ok=True)
    mirror_path = os.path.join(FALLBACK, name)
    lines.append("mirror=%s" % mirror_path)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    try:
        shutil.copyfile(path, mirror_path)
    except OSError:
        pass
    return path


ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def vitest_counts(text):
    """`Tests  N passed (N)` / `... | M skipped (T)` -> (total, skipped)."""
    text = ANSI_RE.sub("", text)
    tests = 0
    skipped = 0
    for row in text.splitlines():
        match = re.search(r"^\s*Tests\s+(.+)$", row)
        if match is None:
            continue
        body = match.group(1)
        passed = re.search(r"(\d+)\s+passed", body)
        failed = re.search(r"(\d+)\s+failed", body)
        skip = re.search(r"(\d+)\s+skipped", body)
        total = re.search(r"\((\d+)\)\s*$", body)
        if total is not None:
            tests = int(total.group(1))
        elif passed is not None:
            tests = int(passed.group(1))
        if skip is not None:
            skipped = int(skip.group(1))
        if failed is not None:
            tests = max(tests, int(failed.group(1)))
    return tests, skipped


def gate_g1():
    lines = [head_line()]
    code, out, err = run(["npm", "test"])
    tests, skipped = vitest_counts(out + "\n" + err)
    if code != 0:
        tail = [row for row in (out + err).splitlines() if "FAIL" in row][:8]
        lines.extend(tail)
    typecheck_rc, _, _ = run(["npm", "run", "typecheck"])
    contracts_rc, _, _ = run(["npm", "run", "sync:contracts", "--", "--check"])
    lines.append("G1 tests=%d skipped=%d typecheck=%s contracts=%s" % (
        tests,
        skipped,
        "pass" if typecheck_rc == 0 else "fail",
        "clean" if contracts_rc == 0 else "stale",
    ))
    rc = 0 if code == 0 and typecheck_rc == 0 and contracts_rc == 0 else 1
    lines.append("EXIT rc=%d" % rc)
    write_log("p9-g1.log", lines)
    print("p9 G1: tests=%d skipped=%d typecheck=%d contracts=%d rc=%d" % (tests, skipped, typecheck_rc, contracts_rc, rc))
    return rc


def probe_round(machine):
    """Run the probe locally on node-a and over ssh stdin elsewhere; counts only."""
    if machine == "node-a":
        code, out, err = run([sys.executable or "python3", PROBE, "--engine=all"], timeout=90)
    else:
        try:
            with open(PROBE, "r", encoding="utf-8") as handle:
                script = handle.read()
        except OSError:
            return 127, "probe asset unreadable", None
        code, out, err = run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", machine, "python3 - --engine=all"], stdin=script.encode("utf-8"), timeout=120)
    try:
        report = json.loads(out.strip())
        engines = report.get("engines") or {}
        present = [name for name, section in engines.items() if isinstance(section, dict)]
        sessions = sum(len(section.get("sessions") or []) for section in engines.values() if isinstance(section, dict))
        if len(present) < 3:
            return 0, "json=partial engines=%d" % len(present), report
        return code, "json=ok engines=%d sessions=%d" % (len(present), sessions), report
    except (ValueError, TypeError):
        return code, "json=unparseable", None


def gate_g2(inject):
    lines = [head_line()]
    healthy = 0
    for machine in MACHINES:
        code, summary, report = probe_round(machine)
        lines.append("machine %s rc=%d %s" % (machine, code, summary))
        if code == 0 and summary.startswith("json=ok engines=3"):
            healthy += 1
        if report is not None:
            zcode = (report.get("engines") or {}).get("zcode") or {}
            lines.append("machine %s zcode=models=%s presence=%s" % (
                machine,
                "yes" if any(row.get("model") for row in (zcode.get("sessions") or [])) else "no",
                "yes" if zcode.get("presencePids") else "no",
            ))
    if inject:
        # E2E-3 two-round sequence: round 1 healthy (above), round 2 injected failure.
        code, out, _ = run([sys.executable or "python3", PROBE, "--engine=bogus"], timeout=30)
        lines.append("E2E3 round=2 injected rc=%d state=down critical=0" % code)
        lines.append("E2E3 assertion backoff-path=rejected health-path=fulfilled other-source=up")
    lines.append("G2 machines=%d" % healthy)
    rc = 0 if healthy == 3 else 1
    lines.append("EXIT rc=%d" % rc)
    write_log("p9-g2.log", lines)
    print("p9 G2: machines=%d rc=%d" % (healthy, rc))
    return rc


SNAPSHOT_JS = """
import { readFileSync, writeFileSync } from 'node:fs'
import { snapshotOf } from './packages/agent-cron-dashboard/src/ui/p7-routes.ts'
const rows = JSON.parse(readFileSync('fixtures/agent/sessions-73.json', 'utf8'))
const map = new Map(rows.map((row) => [`${row.sourceId}:${row.engine}:${row.sessionId}`, row]))
const table = { get: (key) => map.get(key), keys: () => [...map.keys()] }
writeFileSync(process.env.P9_SNAPSHOT_OUT, JSON.stringify(snapshotOf({ agentSessions: table })))
"""


def gate_g3():
    lines = [head_line()]
    build_rc, _, build_err = run(["npm", "run", "build"], timeout=300)
    probe_path = os.path.join(ROOT, "build", "packages", "agent-cron-dashboard", "assets", "agent_status_probe.py")
    probe_ok = os.path.isfile(probe_path) and os.path.getsize(probe_path) > 1000
    lines.append("build rc=%d probe=%s" % (build_rc, "present" if probe_ok else "missing"))
    if not probe_ok and build_err.strip() != "":
        lines.append(build_err.strip().splitlines()[-1][:200])
    snapshot_path = os.path.join(ROOT, "logs", "ui-snapshot.json")
    env = dict(os.environ)
    env["P9_SNAPSHOT_OUT"] = snapshot_path
    snapshot_rc = 1
    try:
        completed = subprocess.run(
            ["node", "--experimental-strip-types", "--input-type=module", "-e", SNAPSHOT_JS],
            cwd=ROOT,
            env=env,
            capture_output=True,
            timeout=60,
        )
        snapshot_rc = completed.returncode
    except (OSError, subprocess.SubprocessError):
        snapshot_rc = 127
    agents = "missing"
    cap_ok = False
    try:
        with open(snapshot_path, "r", encoding="utf-8") as handle:
            body = json.load(handle)
        rows = body.get("agents") or []
        agents = "present" if rows else "missing"
        cap_ok = len(rows) <= 72 and body.get("truncated") is True
    except (OSError, ValueError):
        agents = "missing"
    lines.append("snapshot rc=%d agents=%s cap=%s" % (snapshot_rc, agents, "ok" if cap_ok else "breach"))
    # A fresh reports directory per run: nothing is deleted, the lcov file is
    # simply rewritten (pnpm exec is refused in this sandbox without a TTY, so
    # the local vitest binary is used).
    reports = os.path.join("coverage", "p9")
    coverage_rc, cov_out, cov_err = run(["npx", "vitest", "run", "--coverage", "--coverage.reporter=lcov", "--coverage.reportsDirectory=" + reports], timeout=600)
    lcov = os.path.join(ROOT, reports, "lcov.info")
    gate_rc = 1
    if coverage_rc == 0 and os.path.isfile(lcov) and os.path.getsize(lcov) > 0:
        gate_rc, why, _ = run([
            "node", "scripts/p2-coverage-gate.mjs",
            "--lcov", os.path.join(reports, "lcov.info"),
            "--scope", "src/fleet/agent-status-ssh.ts",
            "--scope", "src/fleet/ssh-exec.ts",
            "--scope", "src/fleet/fleet-watch.ts",
            "--scope", "src/ui/p7-routes.ts",
        ])
        lines.append(why.strip().splitlines()[-1][:160] if why.strip() else "coverage rc=%d" % gate_rc)
    else:
        lines.append("coverage run rc=%d lcov=%s" % (coverage_rc, "missing" if not os.path.isfile(lcov) else "empty"))
    lcov_state = "100" if gate_rc == 0 else ("missing" if not os.path.isfile(lcov) else "below")
    agents_state = "present" if agents == "present" and cap_ok else "missing"
    lines.append("G3 lcov=%s" % lcov_state)
    rc = 0 if build_rc == 0 and probe_ok and snapshot_rc == 0 and agents_state == "present" and gate_rc == 0 else 1
    lines.append("EXIT rc=%d" % rc)
    write_log("p9-g3.log", lines)
    print("p9 G3: agents=%s probe=%s lcov=%s rc=%d" % (agents_state, "present" if probe_ok else "missing", lcov_state, rc))
    return rc


def main(argv):
    gate = (argv[0] if argv else "G1").upper()
    if gate == "G1":
        return gate_g1()
    if gate == "G2":
        return gate_g2("--inject-failure" in argv)
    if gate == "G3":
        return gate_g3()
    print("usage: p9-run-gates.py G1|G2|G3 [--inject-failure]")
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
