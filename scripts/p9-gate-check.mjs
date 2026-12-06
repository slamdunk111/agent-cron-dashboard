#!/usr/bin/env node
/**
 * P9 gate judge (plan S3.8/S3.9, command surface frozen by the plan).
 *
 * Reads the evidence a gate run wrote and prints exactly one verdict line:
 *   GATE G1 PASS tests=<n> skipped=0 typecheck=pass contracts=clean
 *   GATE G2 PASS machines=3 rc=0
 *   GATE G3 PASS agents=present probe=present lcov=100
 *
 * The G1 predicate is `skipped <= 6` (the six historical skips must not grow;
 * R2 item 1), never `skipped == 0`. `--selftest` replays the judge on synthetic
 * logs, including the skipped=7 rejection, before the real verdict is trusted.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Absolute ceiling for the baseline test count (plan S5.1). */
const TEST_FLOOR = 643
/** Historical skips that must not grow (G1 judgement shape). */
const SKIP_CEILING = 6

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback
}

function line(logText, pattern) {
  for (const row of logText.split('\n')) {
    const match = row.match(pattern)
    if (match !== null) return match
  }
  return null
}

/** G1: every command green, no new skips, the baseline not lost. */
export function judgeG1(input) {
  const reasons = []
  if (input.rc !== 0) reasons.push(`EXIT rc=${String(input.rc)}`)
  if (!Number.isFinite(input.tests) || input.tests < TEST_FLOOR) reasons.push(`tests=${String(input.tests)} < ${String(TEST_FLOOR)}`)
  if (!Number.isFinite(input.skipped) || input.skipped > SKIP_CEILING) reasons.push(`skipped=${String(input.skipped)} > ${String(SKIP_CEILING)}`)
  if (input.typecheck !== 'pass') reasons.push(`typecheck=${input.typecheck}`)
  if (input.contracts !== 'clean') reasons.push(`contracts=${input.contracts}`)
  const ok = reasons.length === 0
  return { ok, reasons, verdict: `GATE G1 ${ok ? 'PASS' : 'FAIL'} tests=${String(input.tests)} skipped=${String(input.skipped)} typecheck=${input.typecheck} contracts=${input.contracts}` }
}

/** G2: all three machines answered with a parseable three-engine report. */
export function judgeG2(input) {
  const reasons = []
  if (input.rc !== 0) reasons.push(`EXIT rc=${String(input.rc)}`)
  if (input.machines < 3) reasons.push(`machines=${String(input.machines)} < 3`)
  const ok = reasons.length === 0
  return { ok, reasons, verdict: `GATE G2 ${ok ? 'PASS' : 'FAIL'} machines=${String(input.machines)} rc=${String(input.rc)}` }
}

/** G3: snapshot segment present, probe shipped in the build, new code covered. */
export function judgeG3(input) {
  const reasons = []
  if (input.rc !== 0) reasons.push(`EXIT rc=${String(input.rc)}`)
  if (input.agents !== 'present') reasons.push(`agents=${input.agents}`)
  if (input.probe !== 'present') reasons.push(`probe=${input.probe}`)
  if (String(input.lcov) !== '100') reasons.push(`lcov=${String(input.lcov)}`)
  const ok = reasons.length === 0
  return { ok, reasons, verdict: `GATE G3 ${ok ? 'PASS' : 'FAIL'} agents=${input.agents} probe=${input.probe} lcov=${String(input.lcov)}` }
}

/** Inspect a snapshot body for the agents segment (cap respected). */
function agentsState(snapshotPath) {
  if (snapshotPath === undefined || !existsSync(snapshotPath)) return 'missing'
  try {
    const body = JSON.parse(readFileSync(snapshotPath, 'utf8'))
    if (!Array.isArray(body.agents) || body.agents.length === 0) return 'missing'
    if (body.agents.length > 72) return 'over-cap'
    return 'present'
  } catch {
    return 'unparseable'
  }
}

function probeState(buildDir) {
  if (buildDir === undefined) return 'missing'
  const probe = resolve(buildDir, 'assets', 'agent_status_probe.py')
  return existsSync(probe) && statSync(probe).size > 1000 ? 'present' : 'missing'
}

function main() {
  const gate = arg('gate', 'g1')
  const logPath = arg('log', resolve(root, 'logs', `p9-${gate}.log`))
  if (!existsSync(logPath)) {
    console.log(`GATE ${gate.toUpperCase()} FAIL log=${logPath} (missing)`)
    process.exit(1)
  }
  const text = readFileSync(logPath, 'utf8')
  const exit = line(text, /^EXIT rc=(\d+)$/)
  const rc = exit === null ? 1 : Number(exit[1])
  if (gate === 'g1') {
    const row = line(text, /^G1 tests=(\d+) skipped=(\d+) typecheck=(\w+) contracts=(\w+)$/)
    const result = judgeG1({ rc, tests: Number(row?.[1]), skipped: Number(row?.[2]), typecheck: row?.[3] ?? 'fail', contracts: row?.[4] ?? 'stale' })
    console.log(result.verdict)
    process.exit(result.ok ? 0 : 1)
  }
  if (gate === 'g2') {
    const row = line(text, /^G2 machines=(\d+)$/)
    const result = judgeG2({ rc, machines: Number(row?.[1] ?? 0) })
    console.log(result.verdict)
    process.exit(result.ok ? 0 : 1)
  }
  const agents = agentsState(arg('snapshot', resolve(root, 'logs', 'ui-snapshot.json')))
  const probe = probeState(arg('build', resolve(root, 'build', 'packages', 'agent-cron-dashboard')))
  const lcovRow = line(text, /^G3 lcov=(\w+)$/)
  const result = judgeG3({ rc, agents, probe, lcov: lcovRow?.[1] ?? 'unknown' })
  console.log(result.verdict)
  process.exit(result.ok ? 0 : 1)
}

function selftest() {
  const checks = []
  const pass1 = judgeG1({ rc: 0, tests: 687, skipped: 6, typecheck: 'pass', contracts: 'clean' })
  checks.push(['g1-six-skips-pass', pass1.ok === true])
  const fail1 = judgeG1({ rc: 0, tests: 687, skipped: 7, typecheck: 'pass', contracts: 'clean' })
  checks.push(['g1-seven-skips-fail', fail1.ok === false])
  const fail2 = judgeG1({ rc: 1, tests: 687, skipped: 0, typecheck: 'pass', contracts: 'clean' })
  checks.push(['g1-nonzero-exit-fail', fail2.ok === false])
  const fail3 = judgeG1({ rc: 0, tests: 600, skipped: 0, typecheck: 'pass', contracts: 'clean' })
  checks.push(['g1-baseline-floor', fail3.ok === false])
  const pass2 = judgeG2({ rc: 0, machines: 3 })
  checks.push(['g2-three-machines-pass', pass2.ok === true && pass2.verdict.includes('machines=3')])
  const fail4 = judgeG2({ rc: 0, machines: 2 })
  checks.push(['g2-two-machines-fail', fail4.ok === false])
  const pass3 = judgeG3({ rc: 0, agents: 'present', probe: 'present', lcov: '100' })
  checks.push(['g3-pass', pass3.ok === true])
  const fail5 = judgeG3({ rc: 0, agents: 'missing', probe: 'present', lcov: '100' })
  checks.push(['g3-missing-agents-fail', fail5.ok === false])
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name)
  if (failed.length > 0) {
    console.log(`GATECHECK SELFTEST FAIL: ${failed.join(', ')}`)
    process.exit(1)
  }
  console.log(`GATECHECK SELFTEST OK n=${String(checks.length)}`)
}

if (process.argv.includes('--selftest')) selftest()
else main()
