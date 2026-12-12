#!/usr/bin/env node
/**
 * One-command install for the workbench plugin.
 *
 * `dsh plugin` forwards its arguments to the pnpm that lives inside a profile,
 * so a machine with only Node installed fails at the first `add` with
 * `pnpm was not found`. This script makes the order explicit and checks it:
 *
 *   1. Node >= 22                    (the loader needs `import()` of ESM)
 *   2. pnpm on PATH                  (`npm i -g pnpm`; dsh shells out to it)
 *   3. dsh itself                    (`npm i -g @deepseek-ai/dsh`)
 *   4. a profile                     (`dsh plugin --profile <p> install`)
 *   5. the two packages              (`dsh plugin --profile <p> add <where>`)
 *   6. a config (optional)           (`--demo` writes a token-free sample)
 *   7. verification                  (`--dump-config` must show both rows)
 *
 * Usage:
 *   node scripts/bootstrap.mjs --profile workbench --demo
 *   node scripts/bootstrap.mjs --source tarball:./agent-cron-dashboard-0.2.1.tgz
 *   node scripts/bootstrap.mjs --source dir:build/packages/agent-cron-dashboard
 *   node scripts/bootstrap.mjs --dry-run            # print the plan only
 *
 * The pure half (`planSteps`, `renderProfilePatch`, `parseArgs`) is covered by
 * `test/bootstrap-plan.test.ts`; nothing there touches the network.
 */
import { execFileSync } from 'node:child_process'
import { isMain } from './is-main.mjs'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MIN_NODE_MAJOR = 22
export const DSH_PACKAGE = '@deepseek-ai/dsh'
export const DSH_RANGE = '>=0.2.2-rc.1 <0.3'
export const PACKAGES = ['agent-cron-dashboard', 'dsh-forge-gitcode']

/**
 * What to run, in order, given what the machine already has. `needs` names the
 * prerequisite each step is responsible for, so a dry run reads as a checklist.
 */
export function planSteps({ nodeMajor, hasPnpm, hasDsh, source, pnpmMajor = 0 }) {
  const steps = []
  steps.push({ id: 'node', needs: 'node', run: null, note: `Node ${String(nodeMajor)} >= ${String(MIN_NODE_MAJOR)}` })
  // Pin the major that was actually measured: pnpm 10 is what every clean
  // container ran. pnpm 11+ parks tarball dependencies behind an approval
  // prompt ("Packages awaiting approval") and, worse, the profile then boots
  // with `Cannot find module .../agent-cron-dashboard/index.js` while
  // `--dump-config` still shows the row. Measured on macOS + pnpm 12.18.0.
  if (!hasPnpm) steps.push({ id: 'pnpm', needs: 'pnpm', run: ['npm', 'i', '-g', 'pnpm@10'], note: 'dsh plugin forwards to pnpm; without it the first add fails' })
  else if (pnpmMajor >= 11) steps.push({ id: 'pnpm-toolchain', needs: 'pnpm', run: ['npm', 'i', '-g', '--prefix', '__PNPM_TOOLCHAIN__', 'pnpm@10'], note: `pnpm ${String(pnpmMajor)} parks tarball deps behind "pnpm approve"; this installs pnpm 10 beside it and uses that for the profile` })
  if (!hasDsh) steps.push({ id: 'dsh', needs: 'dsh', run: ['npm', 'i', '-g', `${DSH_PACKAGE}@latest`], note: `dsh platform, engines ${DSH_RANGE}` })
  for (const name of PACKAGES) {
    steps.push({ id: `add:${name}`, needs: 'plugin', run: ['dsh', ...pluginAddArgs(source, name)], note: `install ${name}` })
  }
  return steps
}

/**
 * The tarball for one package inside a directory of tarballs. `npm pack` names
 * them `<name>-<version>.tgz`, so the version never has to be hardcoded here.
 */
export function tarballFor(dir, name, available) {
  const match = available.filter((file) => file.startsWith(`${name}-`) && file.endsWith('.tgz')).sort().pop()
  if (match === undefined) throw new Error(`no ${name}-*.tgz in ${dir}`)
  return join(dir, match)
}

/** `dsh plugin --profile <p> add <target>` — the target depends on the source form. */
export function pluginAddArgs(source, name, available = []) {
  if (source.kind === 'npm') return ['plugin', '--profile', '__PROFILE__', 'add', name]
  if (source.kind === 'tarball') {
    if (source.path.endsWith('.tgz')) return ['plugin', '--profile', '__PROFILE__', 'add', source.path]
    // Without a directory listing (plan time, --dry-run) print the pattern the
    // run will resolve; the CLI swaps this for the real file before executing.
    const target = available.length === 0 ? join(source.path, `${name}-*.tgz`) : tarballFor(source.path, name, available)
    return ['plugin', '--profile', '__PROFILE__', 'add', target]
  }
  return ['plugin', '--profile', '__PROFILE__', 'add', resolve(source.path, name)]
}

/**
 * A config a stranger can actually run: one public repo over anonymous GitHub
 * (no token value anywhere — `tokenEnv` names an env var, it never holds one),
 * fleet off. This is what "看到数据" means on a fresh machine: real issues and
 * PRs from a public repo, no credentials.
 */
export function renderProfilePatch({ login = 'slamdunk111', repo = 'https://github.com/slamdunk111/agent-cron-dashboard', withFleet = false } = {}) {
  const lines = [
    '# Written by scripts/bootstrap.mjs — edit freely.',
    '# 凭据只认环境变量名（tokenEnv），这里不放任何 token 值。',
    '# 身份写的是本仓库作者：播种只认「这个人开的 open PR」，所以换个公开账号才能看到行。',
    '- id: workbench',
    '  config:',
    '    identities:',
    '      - platform: github',
    `        username: ${login}`,
    '        tokenEnv: GITHUB_TOKEN          # 建议设上：匿名只有 60 次/小时，两次启动就见底',
    '    watch:',
    '      repos:',
    `        - ${repo}`,
  ]
  if (withFleet) {
    lines.push('    withFleet: true', '    fleet:', '      - id: local-host', '        kind: agent-status-ssh', '        ssh:', '          host: 127.0.0.1')
  }
  return `${lines.join('\n')}\n`
}

export function parseArgs(argv) {
  const options = { profile: 'workbench', source: 'npm', demo: false, dryRun: false, patch: '', yes: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const value = argv[index + 1]
    if (arg === '--profile') { options.profile = value; index += 1 }
    else if (arg === '--source') { options.source = value; index += 1 }
    else if (arg === '--patch') {
      if (value === undefined || value.startsWith('--')) throw new Error('--patch needs a file path, e.g. --patch ./my-cordis.patch.yml (use --demo to generate the demo config instead)')
      options.patch = value; index += 1
    }
    else if (arg === '--demo') options.demo = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--yes') options.yes = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  options.sourceSpec = parseSource(options.source)
  return options
}

/** `npm` | `tarball:<path>` | `dir:<path>` — anything else is a typo, not a guess. */
export function parseSource(spec) {
  if (spec === 'npm') return { kind: 'npm' }
  if (spec.startsWith('tarball:')) {
    const path = spec.slice('tarball:'.length)
    if (path === '') throw new Error('--source tarball: needs a path')
    return { kind: 'tarball', path }
  }
  if (spec.startsWith('dir:')) {
    const path = spec.slice('dir:'.length)
    if (path === '') throw new Error('--source dir: needs a path')
    return { kind: 'dir', path }
  }
  throw new Error(`--source must be npm, tarball:<path> or dir:<path> (got ${spec})`)
}

function has(binary) {
  try {
    execFileSync('sh', ['-c', `command -v ${binary}`], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * The line users need later, when they want the profile gone. It names the
 * pinned pnpm explicitly because a profile installed with pnpm 10 cannot be
 * `remove`d by pnpm 12: pnpm refuses with "node_modules was installed with a
 * different major version". Measured on macOS (pnpm 12.18.0 + pnpm 10.34.10).
 * @param {{ profile: string, pinnedBin?: string }} options
 * @returns {string} one shell line, ready to paste
 */
export function uninstallHint({ profile, pinnedBin }) {
  const prefix = pinnedBin === undefined ? '' : `PATH="${pinnedBin}:$PATH" `
  return `to remove it later: ${prefix}dsh plugin --profile ${profile} remove ${PACKAGES.join(' ')}`
}

function run(argv, dryRun, env) {
  const line = argv.join(' ')
  console.log(`  $ ${line}`)
  if (!dryRun) execFileSync(argv[0], argv.slice(1), { stdio: 'inherit', env })
}

function main(argv) {
  const options = parseArgs(argv)
  if (options.help) {
    console.log('usage: node scripts/bootstrap.mjs [--profile <p>] [--source npm|tarball:<path>|dir:<path>] [--demo] [--patch <file>] [--dry-run]')
    return 0
  }
  const nodeMajor = Number(process.versions.node.split('.')[0])
  if (nodeMajor < MIN_NODE_MAJOR) {
    console.error(`node ${process.versions.node} is too old; the dsh loader needs ${String(MIN_NODE_MAJOR)}+`)
    return 1
  }
  const hasPnpm = has('pnpm')
  const pnpmMajor = hasPnpm ? Number(execFileSync('pnpm', ['-v'], { encoding: 'utf8' }).trim().split('.')[0]) || 0 : 0
  const steps = planSteps({ nodeMajor, hasPnpm, hasDsh: has('dsh'), source: options.sourceSpec, pnpmMajor })
  // pnpm 11+ needs a pnpm 10 beside it for the profile work (see planSteps).
  const pnpmToolchain = resolve(homedir(), '.dsh', '.tools', 'pnpm10')
  const pinned = hasPnpm && pnpmMajor >= 11
  const childEnv = pinned ? { ...process.env, PATH: `${join(pnpmToolchain, 'bin')}:${process.env.PATH ?? ''}` } : process.env
  console.log(`profile: ${options.profile}   source: ${options.source}${options.dryRun ? '   (dry run)' : ''}`)
  for (const step of steps) {
    console.log(`- ${step.id}: ${step.note}`)
    if (step.run !== null) {
      const available = options.sourceSpec.kind === 'tarball' && !options.sourceSpec.path.endsWith('.tgz')
        ? readdirSync(options.sourceSpec.path)
        : []
      const argv = step.id.startsWith('add:')
        ? ['dsh', ...pluginAddArgs(options.sourceSpec, step.id.slice('add:'.length), available)]
        : step.run
      const replaced = argv.map((part) => (part === '__PROFILE__' ? options.profile : part === '__PNPM_TOOLCHAIN__' ? pnpmToolchain : part))
      run(replaced, options.dryRun, childEnv)
    }
  }

  const profileDir = resolve(homedir(), '.dsh', 'profiles', options.profile)
  const patchPath = resolve(profileDir, 'cordis.patch.yml')
  const wantsPatch = options.demo || options.patch !== ''
  if (wantsPatch) {
    console.log(`- config: ${patchPath}`)
    if (!options.dryRun) {
      if (options.patch !== '') {
        if (!existsSync(options.patch)) throw new Error(`--patch file not found: ${options.patch}`)
        mkdirSync(dirname(patchPath), { recursive: true })
        writeFileSync(patchPath, execFileSync('cat', [options.patch], { encoding: 'utf8' }))
      } else {
        mkdirSync(dirname(patchPath), { recursive: true })
        writeFileSync(patchPath, renderProfilePatch({ withFleet: false }))
      }
    }
  }

  console.log('- verify: dsh plugin rows in seat')
  if (!options.dryRun) {
    const dumped = execFileSync('dsh', ['--profile', options.profile, '--dump-config'], { encoding: 'utf8', env: childEnv })
    const missing = PACKAGES.filter((name) => !dumped.includes(`name: ${name}`))
    if (missing.length > 0) {
      console.error(`plugin rows missing from the profile: ${missing.join(', ')}`)
      return 1
    }
    // A row in `--dump-config` is not proof the code landed: pnpm 11+ keeps a
    // tarball dependency "awaiting approval", the row shows up, and the boot
    // dies on `Cannot find module .../index.js`. Check the file itself.
    const notLinked = PACKAGES.filter((name) => !existsSync(resolve(homedir(), '.dsh', 'profiles', options.profile, 'node_modules', name, 'index.js')))
    if (notLinked.length > 0) {
      console.error(`installed but not on disk (pnpm parked it?): ${notLinked.join(', ')}`)
      console.error('run with pnpm 10 (npm i -g pnpm@10) or approve the tarball deps, then retry')
      return 1
    }
  }

  console.log('')
  console.log(`next: dsh --profile ${options.profile} web`)
  if (!options.dryRun) {
    // Same pnpm the install used, or `remove` fails on a store-major mismatch.
    console.log(uninstallHint({ profile: options.profile, pinnedBin: existsSync(pnpmToolchain) ? join(pnpmToolchain, 'bin') : undefined }))
  }
  if (wantsPatch && !options.dryRun) {
    if (process.env.GITHUB_TOKEN === undefined || process.env.GITHUB_TOKEN === '') {
      console.log('demo watches slamdunk111/agent-cron-dashboard anonymously: GitHub allows 60 requests/hour per IP, so a couple of boots can hit "HTTP 403 remaining 0".')
      console.log('export GITHUB_TOKEN=... for a real look; the config already names the variable, no token goes into the file.')
    } else {
      console.log('demo watches slamdunk111/agent-cron-dashboard with GITHUB_TOKEN from the environment.')
    }
    console.log(`for real data: edit ${patchPath} (schema: config.schema.json in the package)`)

    return 0
  }
  console.log(`config: ${patchPath} is still empty — the board stays blank until identities / watch.repos are filled (see config.schema.json).`)
  return 0
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
