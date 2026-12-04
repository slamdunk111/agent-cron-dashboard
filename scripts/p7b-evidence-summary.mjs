#!/usr/bin/env node
/**
 * P7b evidence summary (A window): every number the report quotes comes from
 * the two fixed gate logs. Writes `../docs/handoff/p7b-evidence.json`.
 *
 * Usage: node scripts/p7b-evidence-summary.mjs
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const handoff = process.env.P7B_LOG_DIR ?? resolve(root, '../docs/handoff')
// A sandbox that refuses `../docs/handoff` writes leaves the logs in the repo-local fallback.
const fallback = resolve(root, '.omo/evidence/p7b-a')
const pick = (name) => (existsSync(resolve(handoff, name)) ? resolve(handoff, name) : resolve(fallback, name))
const LOGS = { g2: pick('p7b-g2.log'), g4: pick('p7b-g4.log') }
const missing = Object.entries(LOGS).filter(([, path]) => !existsSync(path)).map(([name]) => name)
if (missing.length > 0) {
  console.log(`EVIDENCE FAIL (missing log: ${missing.join(', ')})`)
  process.exit(1)
}

const linesOf = (path) => readFileSync(path, 'utf8').split('\n').filter((line) => line.length > 0)
const field = (line, key) => ((new RegExp(`${key}=([^ ]+)`).exec(line) ?? [])[1] ?? '')
const find = (lines, prefix) => lines.find((line) => line.startsWith(prefix)) ?? ''
const oneGate = (lines, name) => {
  const rows = lines.filter((line) => line.startsWith('gate line=') && field(line, 'name') === name)
  return rows.length === 1 ? field(rows[0], 'line') : `ambiguous(${rows.length})`
}
const verdictOf = (lines, gate) => {
  const rows = lines.filter((line) => line.startsWith(`GATE ${gate} `))
  return rows.length === 1 && /^GATE \S+ PASS\b/.test(rows[0]) ? 'PASS' : rows.length === 0 ? 'missing' : 'not-pass'
}

const g2 = linesOf(LOGS.g2)
const g4 = linesOf(LOGS.g4)
const facts = {
  gateG2: field(find(g2, 'EXIT rc='), 'rc'),
  gateG4: field(find(g4, 'EXIT rc='), 'rc'),
  testsTotal: field(find(g2, 'tests total='), 'total'),
  testsSkipped: field(find(g2, 'tests total='), 'skipped'),
  coveragePage: oneGate(g2, 'COVERAGE-PAGE'),
  coverageP7a: oneGate(g2, 'COVERAGE-P7A'),
  typecheck: oneGate(g2, 'TYPECHECK'),
  syncContracts: oneGate(g2, 'SYNC-CONTRACTS'),
  selftest: field(find(g2, '# gate-check selftest '), 'rc'),
  formTextRecord: field(find(g4, 'ui resolve form_text '), 'record'),
  formTextCopy: field(find(g4, 'ui resolve form_text '), 'copy'),
  g2Verdict: verdictOf(g2, 'G2'),
  g4Verdict: verdictOf(g4, 'G4'),
}

const failures = []
if (facts.gateG2 !== '0') failures.push('G2 rc')
if (facts.gateG4 !== '0') failures.push('G4 rc')
if (facts.g2Verdict !== 'PASS') failures.push('G2 verdict')
if (facts.g4Verdict !== 'PASS') failures.push('G4 verdict')
if (Number(facts.testsTotal) < 643 || facts.testsSkipped !== '0') failures.push('tests')
for (const [key, value] of [['coveragePage', 'PASS'], ['coverageP7a', 'PASS'], ['typecheck', 'PASS'], ['syncContracts', 'PASS']]) if (facts[key] !== value) failures.push(key)
if (facts.selftest !== '0') failures.push('selftest')
if (facts.formTextRecord === '' || facts.formTextCopy !== 'ok') failures.push('form_text')

const document = {
  generated_at: new Date().toISOString(),
  facts,
  logs: Object.fromEntries(Object.entries(LOGS).map(([name, path]) => [name, { path, sha256: createHash('sha256').update(readFileSync(path, 'utf8')).digest('hex') }])),
  verdict: failures.length === 0 ? 'PASS' : 'FAIL',
  failures,
}
const target = (() => {
  const preferred = resolve(handoff, 'p7b-evidence.json')
  try {
    writeFileSync(preferred, 'probe')
    return preferred
  } catch {
    // A sandbox that refuses the handoff write keeps the evidence repo-local.
    return resolve(fallback, 'p7b-evidence.json')
  }
})()
writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`)
for (const [key, value] of Object.entries(facts)) console.log(`${key}=${value}`)
console.log(`EVIDENCE ${document.verdict}${document.verdict === 'PASS' ? '' : ` (${document.failures.join(', ')})`}`)
process.exit(document.verdict === 'PASS' ? 0 : 1)
