#!/usr/bin/env node
/**
 * P7b gate judge: parses the fixed logs (`p7b-g2.log`, `p7b-g4.log`) and
 * returns rc=0 only when every assertion holds.
 *
 * Usage:
 *   node scripts/p7b-gate-check.mjs --selftest           # 1 control + 6 mutants
 *   node scripts/p7b-gate-check.mjs --gate G2 --log <path> [--min-total N]
 *   node scripts/p7b-gate-check.mjs --gate G4 --log <path>
 */
import { existsSync, readFileSync } from 'node:fs'

const failures = []
const note = (ok, text) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`)
  if (!ok) failures.push(text)
}

const linesOf = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((line) => line.length > 0) : [])
const find = (lines, prefix) => lines.find((line) => line.startsWith(prefix)) ?? ''
const field = (line, key) => ((new RegExp(`${key}=([^ ]+)`).exec(line) ?? [])[1] ?? '')
const gateLine = (lines, name) => {
  const rows = lines.filter((line) => line.startsWith('gate line=') && field(line, 'name') === name)
  return rows.length === 1 ? field(rows[0], 'line') : `ambiguous(${rows.length})`
}

/** G2: tests, the two coverage scopes, typecheck, the generated contracts and the judge's own selftest. */
function judgeG2(lines, minTotal) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line) && /branch=|dirty=0/.test(line)), 'run head=… dirty=0 line present')
  const tests = find(lines, 'tests total=')
  note(field(tests, 'total') !== '' && Number(field(tests, 'total')) >= minTotal, `tests total=${field(tests, 'total')} >= ${minTotal}`)
  note(field(tests, 'skipped') === '0', 'tests skipped=0')
  note(gateLine(lines, 'COVERAGE-PAGE') === 'PASS', 'gate COVERAGE-PAGE PASS')
  note(gateLine(lines, 'COVERAGE-P7A') === 'PASS', 'gate COVERAGE-P7A PASS')
  note(gateLine(lines, 'TYPECHECK') === 'PASS', 'gate TYPECHECK PASS')
  note(gateLine(lines, 'SYNC-CONTRACTS') === 'PASS', 'gate SYNC-CONTRACTS PASS')
  note(field(find(lines, '# gate-check selftest '), 'rc') === '0', 'gate-check selftest rc=0')
  note(lines.some((line) => line.startsWith('EXIT rc=')), 'closing EXIT rc= line')
}

/** G4: the page half of the resolve conjunction (the tool half belongs to the B window). */
function judgeG4(lines) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line)), 'run head=… dirty=0 line present')
  const form = find(lines, 'ui resolve form_text ')
  note(field(form, 'record') !== '', 'form_text names the record')
  note(field(form, 'copy') === 'ok', 'form_text copy=ok')
  note(/at=\d{4}-\d{2}-\d{2}T/.test(form), 'form_text carries at=<ISO>')
  note(/workbench_resolve/.test(find(lines, 'ui resolve text=')), 'the generated text starts with workbench_resolve')
  note(lines.some((line) => line.startsWith('EXIT rc=')), 'closing EXIT rc= line')
}

/** G1: the real host end to end — boot, token exchange, the page's own fetch, the render. */
function judgeG1(lines) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line)), 'run head=… dirty=0 line present')
  note(/status=303|status=200/.test(find(lines, 'probe token exchange ')), 'launch token exchanged for the session cookie')
  const route = find(lines, 'probe route http ')
  note(field(route, 'status') === '200', 'probe route http status=200')
  note(field(route, 'route') === 'resource', 'the snapshot answered from the registered route (not the fallback)')
  note(lines.some((line) => line.startsWith('probe host booted port=')), 'the real host booted on an OS-assigned port')
  note(lines.some((line) => line.startsWith('ui env chrome=') && /chrome=\d+\.\d+/.test(line)), 'ui env chrome=<measured version>')
  for (const name of ['sidebar-glyph', 'panel-opened', 'page-fetch', 'bundle-served']) {
    const row = lines.find((line) => line.startsWith(`ui dom assert=${name} `))
    note(row !== undefined && field(row, 'verdict') === 'PASS', `ui dom assert=${name} verdict=PASS`)
  }
  const snapshot = find(lines, 'ui page snapshot ')
  note(field(snapshot, 'status') === '200', 'the page fetched the snapshot with status 200')
  note(field(find(lines, 'ui page panel '), 'opened') === 'yes', 'ui page panel opened=yes')
  note(field(find(lines, 'probe owner-storage untouched='), 'untouched') === 'yes', 'owner ~/.dsh/storages untouched=yes')
  note(lines.some((line) => line.startsWith('EXIT rc=')), 'closing EXIT rc= line')
}

/** G3: the six verification screenshots, each with its DOM assertion. */
const SHOTS = ['p7b-community-light', 'p7b-fleet-ledger-light', 'p7b-drawer-light', 'p7b-fleet-dark', 'p7b-empty-light', 'p7b-narrow-768']

function judgeG3(lines) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line)), 'run head=… dirty=0 line present')
  note(lines.some((line) => line.startsWith('ui env chrome=') && /chrome=\d+\.\d+/.test(line)), 'ui env chrome=<measured version>')
  for (const name of SHOTS) {
    const shot = lines.find((line) => line.startsWith(`ui screenshot name=${name} `))
    note(shot !== undefined && Number(field(shot, 'bytes')) > 0, `ui screenshot ${name} written (bytes>0)`)
  }
  const asserts = lines.filter((line) => line.startsWith('ui dom assert='))
  note(asserts.length >= 10, `ui dom asserts present (${asserts.length})`)
  note(asserts.every((line) => field(line, 'verdict') === 'PASS'), 'every dom assertion PASS')
  const required = ['community-table', 'ledger-rows', 'ledger-unresolved', 'drawer-dialog', 'drawer-fields', 'resolve-visible',
    'dark-mode', 'dark-rendered', 'empty-community', 'empty-health', 'empty-jobs', 'empty-ledger', 'narrow-768']
  for (const name of required) {
    const row = asserts.find((line) => line.startsWith(`ui dom assert=${name} `))
    note(row !== undefined && field(row, 'verdict') === 'PASS', `dom assert=${name} verdict=PASS`)
  }
  note(lines.some((line) => line.startsWith('EXIT rc=')), 'closing EXIT rc= line')
}

/** G4B: the tool half of the resolve conjunction, through the approval seam. */
function judgeG4B(lines) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line)), 'run head=… dirty=0 line present')
  const row = find(lines, 'tool resolve ')
  note(field(row, 'record') !== '', 'tool resolve names the record')
  note(['fix-applied', 'wontfix', 'reopen'].includes(field(row, 'action')), 'tool resolve names a legal action')
  note(field(row, 'ok') === 'yes', 'tool resolve ok=yes')
  note(field(row, 'approval') === 'allowed-once', 'tool resolve approval=allowed-once')
  note(/at=\d{4}-\d{2}-\d{2}T/.test(row), 'tool resolve carries at=<ISO>')
  note(lines.some((line) => line.startsWith('EXIT rc=')), 'closing EXIT rc= line')
}

/** One control log per gate plus six negative mutations; selftest passes only if all seven behave. */
function selftest() {
  const controlG2 = [
    'run head=deadbeef branch=p7b-ui-page dirty=0',
    'env load=1.0 nproc=32 at=2026-12-04T10:00:00.000+08:00',
    'tests total=643 skipped=0 at=2026-12-04T10:00:00.000+08:00',
    'gate line=PASS name=COVERAGE-PAGE at=2026-12-04T10:00:00.000+08:00',
    'gate line=PASS name=COVERAGE-P7A at=2026-12-04T10:00:00.000+08:00',
    'gate line=PASS name=TYPECHECK at=2026-12-04T10:00:00.000+08:00',
    'gate line=PASS name=SYNC-CONTRACTS at=2026-12-04T10:00:00.000+08:00',
    '# gate-check selftest rc=0',
    'EXIT rc=0',
  ]
  const controlG4 = [
    'run head=deadbeef branch=p7b-ui-page dirty=0',
    'ui resolve form_text record=rec-1 copy=ok at=2026-12-04T10:00:00.000+08:00',
    'ui resolve text=workbench_resolve {"recordId":"rec-1"}',
    'EXIT rc=0',
  ]
  const mutants = [
    ['no head binding', 'G2', controlG2.filter((line) => !line.startsWith('run head='))],
    ['skipped test', 'G2', controlG2.map((line) => line.replace('skipped=0', 'skipped=1'))],
    ['too few tests', 'G2', controlG2.map((line) => line.replace('total=643', 'total=10'))],
    ['page coverage red', 'G2', controlG2.map((line) => line.replace('name=COVERAGE-PAGE', 'name=COVERAGE-PAGE').replace(/gate line=PASS name=COVERAGE-PAGE/, 'gate line=FAIL name=COVERAGE-PAGE'))],
    ['typecheck red', 'G2', controlG2.map((line) => line.replace(/gate line=PASS name=TYPECHECK/, 'gate line=FAIL name=TYPECHECK'))],
    ['copy failed', 'G4', controlG4.map((line) => line.replace('copy=ok', 'copy=fail'))],
  ]
  const run = (gate, lines, minTotal = 600) => {
    failures.length = 0
    if (gate === 'G2') judgeG2(lines, minTotal)
    else judgeG4(lines)
    const count = failures.length
    failures.length = 0
    return count
  }
  const controlOk = run('G2', controlG2) === 0 && run('G4', controlG4) === 0
  const mutantsCaught = mutants.every(([, gate, lines]) => run(gate, lines) > 0)
  console.log(`SELFTEST ${controlOk && mutantsCaught ? 'PASS' : 'FAIL'} control=${controlOk ? 'pass' : 'fail'} mutants=${mutantsCaught ? 'all-caught' : 'missed'}`)
  process.exit(controlOk && mutantsCaught ? 0 : 1)
}

const argv = process.argv.slice(2)
if (argv.includes('--selftest')) selftest()
else {
  const argOf = (name, fallback) => {
    const index = argv.indexOf(name)
    return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
  }
  const gate = argOf('--gate', '')
  const lines = linesOf(argOf('--log', ''))
  const minTotal = Number(argOf('--min-total', '0'))
  if (gate === 'G2') judgeG2(lines, minTotal)
  else if (gate === 'G4') judgeG4(lines)
  else if (gate === 'G1') judgeG1(lines)
  else if (gate === 'G3') judgeG3(lines)
  else if (gate === 'G4B') judgeG4B(lines)
  else {
    console.log(`FAIL unknown gate ${gate}`)
    process.exit(2)
  }
  console.log(failures.length === 0 ? `GATE ${gate} PASS (0 failure(s))` : `GATE ${gate} FAIL (${failures.length} failure(s))`)
  process.exit(failures.length === 0 ? 0 : 1)
}
