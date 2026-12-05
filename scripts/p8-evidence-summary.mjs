#!/usr/bin/env node
/**
 * P8 evidence summary (S2): transcribes the gate logs and artifact hashes into
 * one machine-generated JSON file. Every count, hash, rc and first/last line
 * comes from the files on disk; nothing here is hand-written.
 *
 * Usage:
 *   node scripts/p8-evidence-summary.mjs [--out .omo/evidence/p8-master/p8-evidence.json]
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '')
const OUT = value('--out') || '.omo/evidence/p8-master/p8-evidence.json'

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')
const field = (line, key) => ((new RegExp(`${key}=([^ ]+)`).exec(line) ?? [])[1] ?? '')
const readLines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((line) => line.length > 0) : [])

const GATES = [
  { id: 'g1', log: '.omo/evidence/p8-master/logs/p8-g1.log', required: ['P8-DARK-MD5', 'P8-LOCALE-PARITY', 'P8-KEY-SHAPE', 'P8-FREEZE-CLEAN', 'P8-LCOV-FRESH'] },
  { id: 'g2', log: '.omo/evidence/p8-master/logs/p8-g2.log', required: ['P8-GLOBAL-TREE', 'P8-MARKET-PARSE', 'P8-BUILD-RESIDUE', 'P8-PACK-FILES', 'P8-LIB-VERDICT', 'P8-FREEZE-CLEAN', 'P8-LCOV-FRESH'] },
]

const ARTIFACTS = [
  'LICENSE',
  'packages/agent-cron-dashboard/LICENSE',
  'packages/dsh-forge-gitcode/LICENSE',
  'market/index.json',
  'README.md',
  'README-en.md',
  'CHANGELOG.md',
  'packages/agent-cron-dashboard/README.md',
  'packages/dsh-forge-gitcode/README.md',
  'fixtures/market/index.json',
  'scripts/p8-market-index-check.mjs',
  'scripts/p8-gate-check.mjs',
  'scripts/p8-evidence-summary.mjs',
  'test/market-index.test.ts',
  '.omo/evidence/p8-master/p8-repo-form-factor.md',
  '.omo/evidence/p8-master/publish-precheck.md',
  '.omo/evidence/p8-master/p8-known-limits.md',
  '.omo/evidence/p8-master/p8-fleet-light.png',
  '.omo/evidence/p8-master/p8-fleet-dark.png',
]

const artifact = (relative) => {
  const absolute = resolve(ROOT, relative)
  if (!existsSync(absolute)) return { path: relative, present: false }
  const buffer = readFileSync(absolute)
  return { path: relative, present: true, bytes: buffer.length, sha256: sha256(buffer) }
}

const gateOf = ({ id, log, required }) => {
  const absolute = resolve(ROOT, log)
  const lines = readLines(absolute)
  if (lines.length === 0) return { id, log, present: false, required: Object.fromEntries(required.map((name) => [name, 'MISSING'])) }
  const rows = Object.fromEntries(required.map((name) => {
    const matches = lines.filter((line) => line.startsWith('gate line=') && field(line, 'name') === name)
    return [name, matches.length === 1 ? field(matches[0], 'line') : `ambiguous(${matches.length})`]
  }))
  const exit = lines.filter((line) => line.startsWith('EXIT rc='))
  const head = lines.find((line) => line.startsWith('run head=')) ?? ''
  const rc = exit.length === 1 ? Number(field(exit[0], 'rc')) : null
  return {
    id,
    log,
    present: true,
    sha256: sha256(readFileSync(absolute)),
    bytes: statSync(absolute).size,
    head,
    first: lines[0],
    last: lines[lines.length - 1],
    exitLines: exit.length,
    rc,
    judgments: rows,
  }
}

const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()

const payload = {
  generatedAt: new Date().toISOString(),
  generator: 'scripts/p8-evidence-summary.mjs',
  repo: head === '' ? '' : { head, branch, dirty: dirty.split('\n').filter(Boolean).length },
  gates: GATES.map(gateOf),
  artifacts: ARTIFACTS.map(artifact),
}

const target = resolve(ROOT, OUT)
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`wrote ${OUT}`)
for (const gate of payload.gates) {
  if (!gate.present) {
    console.log(`gate ${gate.id} log=absent`)
    continue
  }
  const failing = Object.entries(gate.judgments).filter(([, verdict]) => verdict !== 'PASS')
  console.log(`gate ${gate.id} judgments=${Object.keys(gate.judgments).length} rc=${gate.rc} exitLines=${gate.exitLines} failing=${failing.length}`)
}
console.log(`artifacts present=${payload.artifacts.filter((entry) => entry.present).length}/${payload.artifacts.length}`)
process.exit(payload.gates.some((gate) => gate.present && (gate.rc !== 0 || Object.values(gate.judgments).some((verdict) => verdict !== 'PASS'))) ? 1 : 0)
