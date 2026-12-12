import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DSH_PACKAGE,
  MIN_NODE_MAJOR,
  PACKAGES,
  parseArgs,
  parseSource,
  planSteps,
  pluginAddArgs,
  renderProfilePatch,
  tarballFor,
  uninstallHint,
} from '../scripts/bootstrap.mjs'

/**
 * The install order is the whole point of the script: `dsh plugin add` shells
 * out to the pnpm inside the profile, so pnpm has to exist before the first
 * add, and dsh has to exist before any `dsh` invocation at all.
 */
describe('bootstrap: install order', () => {
  const ids = (steps: { id: string }[]) => steps.map((step) => step.id)

  it('puts pnpm before the first plugin add, and dsh before that', () => {
    const steps = planSteps({ nodeMajor: 22, hasPnpm: false, hasDsh: false, source: { kind: 'npm' } })
    const order = ids(steps)
    expect(order[0]).toBe('node')
    expect(order.indexOf('pnpm')).toBeLessThan(order.indexOf('dsh'))
    expect(order.indexOf('dsh')).toBeLessThan(order.indexOf('add:agent-cron-dashboard'))
    expect(order.indexOf('add:agent-cron-dashboard')).toBeLessThan(order.indexOf('add:dsh-forge-gitcode'))
  })

  it('skips what is already installed', () => {
    const steps = planSteps({ nodeMajor: 22, hasPnpm: true, hasDsh: true, source: { kind: 'npm' } })
    expect(ids(steps)).toEqual(['node', ...PACKAGES.map((name) => `add:${name}`)])
  })

  it('puts pnpm 10 beside a pnpm 11+ instead of trusting the approval prompt', () => {
    const steps = planSteps({ nodeMajor: 22, hasPnpm: true, hasDsh: true, source: { kind: 'npm' }, pnpmMajor: 12 })
    const toolchain = steps.find((step) => step.id === 'pnpm-toolchain')
    expect(toolchain?.run).toEqual(['npm', 'i', '-g', '--prefix', '__PNPM_TOOLCHAIN__', 'pnpm@10'])
    expect(toolchain?.note).toMatch(/approve/)
  })

  it('pins the pnpm major that was measured when it has to install one', () => {
    const steps = planSteps({ nodeMajor: 22, hasPnpm: false, hasDsh: true, source: { kind: 'npm' } })
    expect(steps.find((step) => step.id === 'pnpm')?.run?.join(' ')).toContain('pnpm@10')
  })

  it('adds one step per package, both of them', () => {
    const steps = planSteps({ nodeMajor: 22, hasPnpm: true, hasDsh: true, source: { kind: 'npm' } })
    expect(ids(steps).filter((id) => id.startsWith('add:'))).toEqual(['add:agent-cron-dashboard', 'add:dsh-forge-gitcode'])
  })

  it('installs the dsh platform package, not the shell that shares the name', () => {
    const steps = planSteps({ nodeMajor: 22, hasPnpm: true, hasDsh: false, source: { kind: 'npm' } })
    const dsh = steps.find((step) => step.id === 'dsh')
    expect((dsh?.run ?? []).join(' ')).toContain(`${DSH_PACKAGE}@latest`)
    expect(DSH_PACKAGE.startsWith('@deepseek-ai/')).toBe(true)
  })

  it('refuses to plan on an old node instead of failing later', () => {
    expect(MIN_NODE_MAJOR).toBeGreaterThanOrEqual(22)
  })
})

describe('bootstrap: source forms', () => {
  it('targets the package name for npm', () => {
    expect(pluginAddArgs({ kind: 'npm' }, 'agent-cron-dashboard')).toEqual([
      'plugin', '--profile', '__PROFILE__', 'add', 'agent-cron-dashboard',
    ])
  })

  it('targets a single tarball verbatim', () => {
    expect(pluginAddArgs({ kind: 'tarball', path: './a.tgz' }, 'agent-cron-dashboard')).toEqual([
      'plugin', '--profile', '__PROFILE__', 'add', './a.tgz',
    ])
  })

  it('picks the right tarball out of a directory, without a hardcoded version', () => {
    const available = ['agent-cron-dashboard-0.2.1.tgz', 'dsh-forge-gitcode-0.2.1.tgz', 'README.md']
    expect(tarballFor('/pkg', 'agent-cron-dashboard', available)).toBe('/pkg/agent-cron-dashboard-0.2.1.tgz')
    expect(tarballFor('/pkg', 'dsh-forge-gitcode', available)).toBe('/pkg/dsh-forge-gitcode-0.2.1.tgz')
    expect(() => tarballFor('/pkg', 'missing-pkg', available)).toThrow(/no missing-pkg-/)
  })

  it('prints a resolvable pattern when the directory is not listed yet', () => {
    const args = pluginAddArgs({ kind: 'tarball', path: '/pkg' }, 'agent-cron-dashboard')
    expect(args[args.length - 1]).toBe('/pkg/agent-cron-dashboard-*.tgz')
  })

  it('joins the directory when a tarball set is passed as a folder', () => {
    const args = pluginAddArgs({ kind: 'tarball', path: '/pkg' }, 'agent-cron-dashboard', ['agent-cron-dashboard-0.2.1.tgz'])
    expect(args[args.length - 1]).toBe('/pkg/agent-cron-dashboard-0.2.1.tgz')
  })

  it('joins the package directory for a source build', () => {
    const args = pluginAddArgs({ kind: 'dir', path: '/tmp/build' }, 'dsh-forge-gitcode')
    expect(args[args.length - 1]).toBe(resolve('/tmp/build', 'dsh-forge-gitcode'))
  })

  it('rejects an unknown source instead of guessing', () => {
    expect(() => parseSource('gitlab')).toThrow(/--source/)
    expect(() => parseSource('tarball:')).toThrow(/path/)
    expect(() => parseSource('dir:')).toThrow(/path/)
  })

  it('parses the command line it documents', () => {
    const options = parseArgs(['--profile', 'demo', '--source', 'tarball:./x.tgz', '--demo', '--dry-run'])
    expect(options.profile).toBe('demo')
    expect(options.demo).toBe(true)
    expect(options.dryRun).toBe(true)
    expect(options.sourceSpec).toEqual({ kind: 'tarball', path: './x.tgz' })
    expect(() => parseArgs(['--nope'])).toThrow(/unknown argument/)
  })
})

describe('bootstrap: the config it writes', () => {
  const patch = renderProfilePatch()

  it('never carries a token value, only an env var name when one is needed', () => {
    expect(patch).not.toMatch(/gh[opsu]_[A-Za-z0-9]{10,}/)
    expect(patch).not.toMatch(/glpat-[A-Za-z0-9]{10,}/)
    expect(patch).not.toMatch(/sk-[A-Za-z0-9]{10,}/)
    expect(patch).not.toMatch(/token\s*:\s*\S/)
  })

  it('watches a public repo and names the token variable without holding one', () => {
    expect(patch).toContain('platform: github')
    expect(patch).toContain('https://github.com/slamdunk111/agent-cron-dashboard')
    expect(patch).toContain('tokenEnv: GITHUB_TOKEN')
    expect(patch).not.toContain('withFleet')
  })

  it('is a top-level patch list with the workbench row', () => {
    expect(patch).toContain('\n- id: workbench\n')
    expect(patch).toContain('  config:')
    expect(patch.split('\n')[0].startsWith('#')).toBe(true)
  })
})

describe('bootstrap: dry run', () => {
  const script = resolve(import.meta.dirname, '../scripts/bootstrap.mjs')
  const output = execFileSync(process.execPath, [script, '--dry-run', '--profile', 'demo'], { encoding: 'utf8' })

  it('prints the plan without touching the profile', () => {
    expect(output).toContain('profile: demo')
    expect(output).toContain('add:agent-cron-dashboard')
    expect(output).toContain('add:dsh-forge-gitcode')
    expect(output).toContain('dsh --profile demo web')
  })
})

describe('bootstrap: arguments', () => {
  it('says what --patch expects instead of "file not found: undefined"', () => {
    expect(() => parseArgs(['--patch'])).toThrow(/needs a file path/)
  })

  it('still accepts a real path after --patch', () => {
    expect(parseArgs(['--patch', './x.yml']).patch).toBe('./x.yml')
  })
})

describe('bootstrap: started through a symlinked path', () => {
  it('still runs (macOS /tmp is a symlink to /private/tmp)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bootstrap-link-'))
    const link = join(dir, 'bootstrap.mjs')
    symlinkSync(resolve(import.meta.dirname, '../scripts/bootstrap.mjs'), link)
    const output = execFileSync(process.execPath, [link, '--help'], { encoding: 'utf8' })
    expect(output).toContain('usage:')
  })
})

describe('bootstrap: a row in --dump-config is not proof the code landed', () => {
  it('checks the package file itself before saying done', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../scripts/bootstrap.mjs'), 'utf8')
    expect(source).toContain("'node_modules', name, 'index.js'")
    expect(source).toContain('installed but not on disk')
  })
})

describe('bootstrap: the way back out', () => {
  it('names the pinned pnpm when one was installed', () => {
    const hint = uninstallHint({ profile: 'workbench', pinnedBin: '/Users/me/.dsh/.tools/pnpm10/bin' })
    expect(hint).toContain('PATH="/Users/me/.dsh/.tools/pnpm10/bin:$PATH"')
    expect(hint).toContain('dsh plugin --profile workbench remove agent-cron-dashboard dsh-forge-gitcode')
  })

  it('stays plain when the machine had pnpm 10 all along', () => {
    const hint = uninstallHint({ profile: 'workbench' })
    expect(hint.startsWith('to remove it later: dsh plugin')).toBe(true)
    expect(hint).not.toContain('PATH=')
  })
})
