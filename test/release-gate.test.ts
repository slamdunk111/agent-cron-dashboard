import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { FORBIDDEN, judgeGate, judgeMacLeg, REQUIRED_BOOT, REQUIRED_MAC, toolsetFor } from '../scripts/release-gate.mjs'

/**
 * The gate exists because 0.2.0 and 0.2.1 both shipped a package nobody had
 * installed. These fixtures are real lines from the three containers used on
 * 2026-12-12 (the passing one and the two that were broken), so the rules are
 * pinned to what actually happened rather than to what seemed likely.
 */

const PASSING_INSTALL = `- add:agent-cron-dashboard: install agent-cron-dashboard
  $ dsh plugin --profile gate add /opt/pkgs/agent-cron-dashboard-0.2.1.tgz
Packages: +1
+
Progress: resolved 2, reused 1, downloaded 1, added 1, done
- config: /root/.dsh/profiles/gate/cordis.patch.yml
- verify: dsh plugin rows in seat

next: dsh --profile gate web
demo watches octocat/example anonymously: GitHub allows 60 requests/hour per IP`

const PASSING_DUMP = `  name: agent-cron-dashboard
  name: dsh-forge-gitcode`

const PASSING_BOOT = `workbench: storage domains opened (11)
identity github state=up message=""
p3 ready: 1 repo(s), interval 300000ms
health community:seed:github state=up message=""
p2 round: seeded 0 pr(s), stored 12 closed row(s), +0/-0 watch(es)
p2 ready: 0 pr watch(es), poll 300000ms
poll platform=github ok=true considered=43 changed=43 queued=43
p5 idle: withFleet=false in the config; the fleet watch stays unmounted`

describe('release gate: the judgement', () => {
  it('passes the logs a clean container actually printed', () => {
    const verdict = judgeGate({ installLog: PASSING_INSTALL, dumpConfig: PASSING_DUMP, bootLog: PASSING_BOOT })
    expect(verdict.problems).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  it('fails when the install never reached the profile check (0.2.0 shape)', () => {
    const verdict = judgeGate({
      installLog: 'Error [ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING]: Type Stripping is not supported inside node_modules',
      dumpConfig: '',
      bootLog: '',
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems.join('\n')).toContain('verify: dsh plugin rows in seat')
    expect(verdict.problems.join('\n')).toContain('ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING')
  })

  it('fails when a clean box would need a gh binary it does not have', () => {
    const verdict = judgeGate({
      installLog: PASSING_INSTALL,
      dumpConfig: PASSING_DUMP,
      bootLog: `${PASSING_BOOT}\nhealth community:github:pr:x/y/1 state=degraded message="unavailable: spawn gh ENOENT"`,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems.join('\n')).toContain('spawn gh ENOENT')
  })

  it('fails when the probe asset is not in the package', () => {
    const verdict = judgeGate({
      installLog: PASSING_INSTALL,
      dumpConfig: PASSING_DUMP,
      bootLog: `${PASSING_BOOT}\np9: the agent-status probe asset is missing`,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems.join('\n')).toContain('probe asset is missing')
  })

  it('fails when a package row never made it into the profile', () => {
    const verdict = judgeGate({
      installLog: PASSING_INSTALL,
      dumpConfig: '  name: agent-cron-dashboard',
      bootLog: PASSING_BOOT,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems.join('\n')).toContain('dsh-forge-gitcode')
  })

  it('fails when the board never polled', () => {
    const verdict = judgeGate({
      installLog: PASSING_INSTALL,
      dumpConfig: PASSING_DUMP,
      bootLog: 'workbench: storage domains opened (11)',
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems.join('\n')).toContain('poll platform=github')
  })

  it('treats a 403 as fine — the gate wants a poll, not data', () => {
    const verdict = judgeGate({
      installLog: PASSING_INSTALL,
      dumpConfig: PASSING_DUMP,
      bootLog: `${PASSING_BOOT}\npoll platform=github ok=false considered=0 changed=0 queued=0\nhealth community:seed:github state=degraded message="owner/repo: HTTP 403"`,
    })
    expect(verdict.ok).toBe(true)
  })

  it('names the failures a stranger would hit', () => {
    expect(FORBIDDEN).toContain('pnpm was not found')
    expect(FORBIDDEN).toContain('missing peer')
  })

  it('asks for a docker host by name instead of carrying one', () => {
    const gate = readFileSync(resolve(import.meta.dirname, '../scripts/release-gate.mjs'), 'utf8')
    expect(gate).toContain('RELEASE_GATE_HOST')
    expect(gate).toContain("'release-gate-host'")
  })
})

describe('release gate: it is wired in front of npm publish', () => {
  const pack = readFileSync(resolve(import.meta.dirname, '../scripts/pack-npm.mjs'), 'utf8')

  it('packs the same dirs npm would publish and gates them', () => {
    expect(pack).toContain("import { runGate } from './release-gate.mjs'")
    expect(pack).toContain("mode === 'publish'")
    expect(pack).toContain('runGate({ dirs: built, requireMac: true })')
    expect(pack).toContain('nothing was published')
  })

  it('keeps the emergency skip loud rather than silent', () => {
    expect(pack).toContain('--skip-gate')
    expect(pack).toContain('WARNING: --skip-gate')
  })

  it('boots long enough for one poll cycle to print', () => {
    const gate = readFileSync(resolve(import.meta.dirname, '../scripts/release-gate.mjs'), 'utf8')
    expect(gate).toContain('bootSeconds ?? 60')
    expect(gate).toContain('rm -rf /tmp/release-gate')
    expect(REQUIRED_BOOT).toContain('poll platform=github')
  })
})

describe('release gate: the container gets the whole toolset, not just the entry', () => {
  const entry = resolve(import.meta.dirname, '../scripts/bootstrap.mjs')

  it('ships the entry first, then every local module it imports', () => {
    const tools = toolsetFor(entry).map((tool) => tool.split('/').pop())
    expect(tools[0]).toBe('bootstrap.mjs')
    // The gate died on exactly this: bootstrap imports is-main.mjs, the
    // container only had bootstrap.mjs, and node shouted ERR_MODULE_NOT_FOUND.
    expect(tools).toContain('is-main.mjs')
  })

  it('never ships a file twice', () => {
    const tools = toolsetFor(entry)
    expect(new Set(tools).size).toBe(tools.length)
  })
})

/** Real lines from the macOS leg on 2026-12-12 (arm64, Node 26, pnpm 12). */
const PASSING_MAC = `mac node: v26.5.1
mac dsh: 0.2.2-rc.5
- add:agent-cron-dashboard: install agent-cron-dashboard
- verify: dsh plugin rows in seat
mac install: rows=2
mac boot: storage-ok
mac boot: poll-ran
mac boot: rate-limited-lines=0
mac uninstall: rows=0 nm=0
mac residue: real-dsh-before=30 after=30
mac residue: real-dsh-unchanged
mac gate: PASS`

describe('release gate: the macOS leg is not optional decoration', () => {
  it('passes a leg that installed, booted, uninstalled and left ~/.dsh alone', () => {
    expect(judgeMacLeg({ log: PASSING_MAC })).toEqual({ ok: true, problems: [] })
  })

  it('fails when the uninstall never happened', () => {
    const log = PASSING_MAC.replace('mac uninstall: rows=0 nm=0\n', '')
    const verdict = judgeMacLeg({ log })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems.join(' ')).toContain('mac uninstall: rows=0 nm=0')
  })

  it('fails when the leg touched the real profile', () => {
    const log = PASSING_MAC.replace('mac residue: real-dsh-unchanged', 'mac residue: real-dsh-before=30 after=31')
    expect(judgeMacLeg({ log }).ok).toBe(false)
  })

  it('fails when the leg did not run at all', () => {
    const verdict = judgeMacLeg({ log: '' })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems.length).toBe(REQUIRED_MAC.length)
  })

  it('carries the failure lines the script printed', () => {
    const log = `${PASSING_MAC}\nmac FAIL: pnpm parked the tarballs\nmac gate: FAIL`
    const verdict = judgeMacLeg({ log })
    expect(verdict.ok).toBe(false)
    expect(verdict.problems).toContain('mac FAIL: pnpm parked the tarballs')
  })
})
