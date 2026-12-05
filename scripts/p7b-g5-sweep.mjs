#!/usr/bin/env node
/**
 * P7b G5 sweep (C window): the R8-005 disposition is machine-counted, never
 * hand-written. Two reports are swept for the two retired tokens the R8 note
 * names; the P7 report lives under `../docs/handoff` (read-only for the worker
 * sandbox), so its on-disk count may only be carried by a bound disposition
 * record — a missing record fails the gate instead of passing quietly.
 *
 * Usage: node scripts/p7b-g5-sweep.mjs [--p7 <report>] [--p7b <report>] [--binding <record>]
 * Writes `.omo/evidence/p7b-c/p7b-g5.log` and `.omo/evidence/p7b-c/p7b-evidence.json`.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const outDir = resolve(root, '.omo/evidence/p7b-c')
const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}

const P7 = resolve(root, argOf('--p7', '../docs/handoff/P7-实施总结与质量报告.md'))
const P7B = resolve(root, argOf('--p7b', '.omo/evidence/p7b-c/P7b-实施总结与质量报告.md'))
const BINDING = resolve(root, argOf('--binding', '.omo/evidence/p7b-c/P7-报告-R8-005-处置记录.md'))
const RETIRED = ['326', '不可行']
const DECLARATION = '绑定 R8-005 处置记录＋本批报告全文回扫替代'

const now = () => new Date().toISOString()
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const occurrences = (text, token) => text.split(token).length - 1
const lineHits = (text) => text.split('\n').filter((line) => RETIRED.some((token) => line.includes(token))).length
const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null)
/** Line count as `wc -l` reads it: newline-terminated lines, not split segments. */
const newlineLines = (text) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0)

const head = git('rev-parse', 'HEAD')
const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
const dirty = git('status', '--porcelain').split('\n').filter((line) => line.length > 0).length
const commits = Number(git('rev-list', '--count', 'd45cb54..HEAD'))

const failures = []
const lines = []
const push = (line) => lines.push(line)

push(`run head=${head} branch=${branch} dirty=${dirty}`)
push('run command=node scripts/p7b-g5-sweep.mjs')
push(`run started=${now()}`)

const sweepOf = (label, path, text) => {
  const facts = text === null
    ? { label, path, present: 'no', lines: '0', hits: '0', first: '-', second: '-' }
    : {
        label,
        path,
        present: 'yes',
        lines: String(newlineLines(text)),
        hits: String(lineHits(text)),
        first: String(occurrences(text, RETIRED[0])),
        second: String(occurrences(text, RETIRED[1])),
      }
  push(`sweep report=${facts.label} path=${facts.path} present=${facts.present} lines=${facts.lines} hits=${facts.hits} token1=${facts.first} token2=${facts.second} at=${now()}`)
  return facts
}

const p7b = sweepOf('P7b', P7B, read(P7B))
const p7 = sweepOf('P7', P7, read(P7))
if (p7b.present !== 'yes') failures.push('P7b report missing')
if (p7b.first !== '0' || p7b.second !== '0') failures.push(`P7b sweep token1=${p7b.first} token2=${p7b.second}`)

const bindingText = read(BINDING)
const declares = bindingText !== null && bindingText.includes(DECLARATION) && bindingText.includes('R8-005') ? 'yes' : 'no'
push(`sweep binding path=${BINDING} present=${bindingText === null ? 'no' : 'yes'} declaration=${declares} at=${now()}`)

if (p7.present !== 'yes') failures.push('P7 report missing')
if (declares !== 'yes') failures.push('binding record missing or without the declaration sentence')

push(`gate line=${p7b.first === '0' && p7b.second === '0' ? 'PASS' : 'FAIL'} name=G5-SWEEP-P7B token1=${p7b.first} token2=${p7b.second}`)
if (p7.present !== 'yes') {
  push('gate line=FAIL name=G5-SWEEP-P7 missing')
} else if (p7.first === '0' && p7.second === '0') {
  push(`gate line=PASS name=G5-SWEEP-P7 token1=${p7.first} token2=${p7.second}`)
} else {
  // The P7 report is read-only here: its on-disk count stays and rides the bound record.
  push(`gate line=${declares === 'yes' ? 'BOUND' : 'FAIL'} name=G5-SWEEP-P7 token1=${p7.first} token2=${p7.second} binding=${BINDING}`)
}

const pass = failures.length === 0
push(`GATE G5 ${pass ? 'PASS' : 'FAIL'} (${String(failures.length)} failure(s))`)
for (const failure of failures) push(`# judge: ${failure}`)
push(`EXIT rc=${pass ? '0' : '1'}`)

mkdirSync(outDir, { recursive: true })
const logPath = resolve(outDir, 'p7b-g5.log')
writeFileSync(logPath, `${lines.join('\n')}\n`)

const upstream = {
  g2: '.omo/evidence/p7b-a/p7b-g2.log',
  g4: '.omo/evidence/p7b-a/p7b-g4.log',
  g1: '.omo/evidence/p7b-b/p7b-g1.log',
  g3: '.omo/evidence/p7b-b/p7b-g3.log',
  g4b: '.omo/evidence/p7b-b/p7b-g4b.log',
  g4bLadder1: '.omo/evidence/p7b-b/p7b-g4b-ladder1.log',
}
const upstreamLogs = {}
for (const [name, rel] of Object.entries(upstream)) {
  const path = resolve(root, rel)
  upstreamLogs[name] = existsSync(path)
    ? { path, sha256: sha256(readFileSync(path, 'utf8')) }
    : { path, sha256: 'missing' }
}

const document = {
  generated_at: now(),
  facts: {
    head,
    branch,
    dirty,
    commits,
    p7bSweepToken1: p7b.first,
    p7bSweepToken2: p7b.second,
    p7bSweepLines: p7b.lines,
    p7SweepToken1: p7.first,
    p7SweepToken2: p7.second,
    p7SweepLines: p7.lines,
    p7Binding: declares,
    g5Verdict: pass ? 'PASS' : 'FAIL',
  },
  logs: { g5: { path: logPath, sha256: sha256(readFileSync(logPath, 'utf8')) }, ...upstreamLogs },
  verdict: pass ? 'PASS' : 'FAIL',
  failures,
}
writeFileSync(resolve(outDir, 'p7b-evidence.json'), `${JSON.stringify(document, null, 2)}\n`)

console.log(lines.join('\n'))
process.exit(pass ? 0 : 1)
