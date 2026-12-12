#!/usr/bin/env node
/**
 * Release gate: install the packed tarballs on a clean machine and boot the
 * board, before anything goes to npm.
 *
 * 0.2.0 and 0.2.1 were both published without this step, and both times the
 * first person to install them was the one who found out (`ERR_UNSUPPORTED_
 * NODE_MODULES_TYPE_STRIPPING`, a probe asset that never made it into `files`,
 * a `gh` binary a clean box does not have). A pack nobody installed is not a
 * release.
 *
 * The shape: `npm pack` the materialised dirs (byte for byte what npm would
 * publish), copy them plus `scripts/bootstrap.mjs` into a throwaway container
 * on a remote docker host over ssh, install with `--demo`, boot `dsh web` for
 * a minute, then read the logs. The judgement itself is {@link judgeGate} — a
 * pure function, so the rules are tested without a host.
 *
 *   RELEASE_GATE_HOST=build-box node scripts/release-gate.mjs   # both packages
 *   node scripts/release-gate.mjs --dry-run       # what it would do
 *   node scripts/release-gate.mjs --keep          # leave the container behind
 *
 * Environment: `RELEASE_GATE_HOST` (ssh alias of a docker host, no default — the
 * repo does not know your machines), `RELEASE_GATE_IMAGE`
 * (default the daocloud mirror of `node:22-bookworm-slim`), `RELEASE_GATE_SSH`
 * (extra ssh args). GitHub is read anonymously here: 403 is fine, the gate only
 * wants to see that a poll ran, not what it found.
 */
import { execFileSync } from 'node:child_process'
import { isMain } from './is-main.mjs'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '..')

/** The install's own last step — bootstrap prints it only when the rows land. */
export const REQUIRED_INSTALL = ['- verify: dsh plugin rows in seat']

/** Both plugin rows the profile must carry after installing. */
export const REQUIRED_DUMP = ['name: agent-cron-dashboard', 'name: dsh-forge-gitcode']

/** The boot must get this far: storage open, and a poll that actually ran. */
export const REQUIRED_BOOT = ['workbench: storage domains opened', 'poll platform=github']

/**
 * "A stranger's first install would fail" markers. Any hit is fatal; the list
 * is what actually went wrong on the two releases that skipped this gate.
 */
export const FORBIDDEN = [
  'ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING',
  'ERR_MODULE_NOT_FOUND',
  'Cannot find module',
  'spawn gh ENOENT',
  'pnpm was not found',
  'missing peer',
  'the agent-status probe asset is missing',
  'npm error code',
]

/**
 * Reads the three captured outputs and says pass/fail.
 * @param {{ installLog: string, dumpConfig: string, bootLog: string }} captured
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function judgeGate({ installLog, dumpConfig, bootLog }) {
  const problems = []
  for (const needle of REQUIRED_INSTALL) {
    if (!installLog.includes(needle)) problems.push(`install log is missing "${needle}"`)
  }
  for (const needle of REQUIRED_DUMP) {
    if (!dumpConfig.includes(needle)) problems.push(`--dump-config is missing "${needle}"`)
  }
  for (const needle of REQUIRED_BOOT) {
    if (!bootLog.includes(needle)) problems.push(`boot log is missing "${needle}"`)
  }
  const everything = `${installLog}\n${dumpConfig}\n${bootLog}`
  for (const needle of FORBIDDEN) {
    if (everything.includes(needle)) problems.push(`logs contain "${needle}" — a clean machine would hit this`)
  }
  return { ok: problems.length === 0, problems }
}

/**
 * Lines the macOS leg must print. Written by `scripts/gate-macos.sh`, which
 * runs the whole cycle in a throwaway $HOME and only prints a marker once the
 * thing it describes actually happened.
 */
export const REQUIRED_MAC = [
  'mac install: rows=2',
  'mac boot: storage-ok',
  'mac boot: poll-ran',
  'mac uninstall: rows=0 nm=0',
  'mac residue: real-dsh-unchanged',
]

/**
 * Pass/fail for the macOS leg, from its stdout. Same forbidden needles as the
 * container leg, plus the markers above — a leg that never ran cannot pass by
 * staying silent, which is exactly how the `/tmp` symlink bug hid.
 * @param {{ log: string }} captured
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function judgeMacLeg({ log }) {
  const problems = []
  for (const needle of REQUIRED_MAC) {
    if (!log.includes(needle)) problems.push(`macOS leg is missing "${needle}"`)
  }
  for (const needle of FORBIDDEN) {
    if (log.includes(needle)) problems.push(`macOS leg contains "${needle}" — the install is broken there too`)
  }
  if (log.includes('mac FAIL:')) {
    for (const line of log.split('\n').filter((one) => one.startsWith('mac FAIL:'))) problems.push(line)
  }
  return { ok: problems.length === 0, problems }
}

/**
 * The macOS leg: push the tarballs and the toolset to a Mac over ssh, run
 * `gate-macos.sh` there, read what it printed. Returns the log either way —
 * the caller judges it, so a crash reads as a failed leg, not as "no result".
 * @param {{ host: string, extraArgs: string[], tarballDir: string, log: (line: string) => void, bootSeconds?: number }} options
 * @returns {string}
 */
export function runMacLeg({ host, extraArgs, tarballDir, log, bootSeconds }) {
  const remote = '/tmp/acd-gate-mac'
  const tarballs = existsSync(tarballDir)
    ? readdirSync(tarballDir).filter((name) => name.endsWith('.tgz')).map((name) => resolve(tarballDir, name))
    : []
  if (tarballs.length === 0) throw new Error(`no tarballs in ${tarballDir}`)
  ssh(host, extraArgs, `rm -rf ${remote}; mkdir -p ${remote}/pkgs ${remote}/tools; true`)
  for (const tgz of tarballs) pushFile(host, extraArgs, tgz, `${remote}/pkgs/${basename(tgz)}`)
  for (const tool of toolsetFor(resolve(root, 'scripts/bootstrap.mjs'))) pushFile(host, extraArgs, tool, `${remote}/tools/${basename(tool)}`)
  log(`macOS leg on ${host}: ${String(tarballs.length)} tarball(s), boot ${String(bootSeconds ?? 45)}s`)
  let output = ''
  try {
    output = ssh(host, extraArgs, `bash -s -- ${remote}/pkgs ${remote}/tools ${String(bootSeconds ?? 45)}`, readFileSync(resolve(root, 'scripts/gate-macos.sh')))
  } catch (error) {
    output = `${error instanceof Error ? error.message : String(error)}\n${String(error.stdout ?? '')}`
  } finally {
    ssh(host, extraArgs, `rm -rf ${remote}; true`)
  }
  for (const line of output.split('\n')) if (line.startsWith('mac ')) log(`  ${line}`)
  return output
}

/** `npm pack` a materialised dir and return the tgz it wrote. */
export function packDir(dir) {
  const printed = execFileSync('npm', ['pack', '--silent'], { cwd: dir, encoding: 'utf8' }).trim()
  const name = printed.split('\n').pop()?.trim()
  if (name === undefined || name === '') throw new Error(`npm pack said nothing for ${dir}`)
  return resolve(dir, name)
}

/** One command on the gate host. */
function ssh(host, extraArgs, command, input) {
  return execFileSync('ssh', [...extraArgs, host, command], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    input,
  })
}

/**
 * The bootstrap entry plus every local module it pulls in, transitively. The
 * container only gets what this returns, so a new `import './x.mjs'` inside
 * bootstrap must show up here or the gate dies with ERR_MODULE_NOT_FOUND —
 * which is what happened the first time this gate ran after `is-main.mjs`
 * was extracted.
 * @param {string} entry absolute path of the entry script
 * @returns {string[]} absolute paths, entry first, no duplicates
 */
export function toolsetFor(entry) {
  const seen = new Set()
  const walk = (file) => {
    const abs = resolve(file)
    if (seen.has(abs)) return
    seen.add(abs)
    for (const match of readFileSync(abs, 'utf8').matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
      const next = resolve(abs, '..', match[1])
      if (existsSync(next)) walk(next)
    }
  }
  walk(entry)
  return [...seen]
}

/** Push one local file onto the host through ssh's stdin (no scp, no quoting games). */
function pushFile(host, extraArgs, localPath, remotePath) {
  ssh(host, extraArgs, `mkdir -p "$(dirname '${remotePath}')" && cat > '${remotePath}'`, readFileSync(localPath))
}

/**
 * Runs the gate end to end. Exported so `pack-npm.mjs --publish` can call it
 * in-process instead of shelling out to itself.
 * @param {{ dirs?: string[], host?: string, image?: string, keep?: boolean, bootSeconds?: number, log?: (line: string) => void }} [options]
 */
export function runGate(options = {}) {
  const log = options.log ?? ((line) => console.log(line))
  const dirs = options.dirs ?? [resolve(root, 'build/npm/agent-cron-dashboard'), resolve(root, 'build/npm/dsh-forge-gitcode')]
  const host = options.host ?? process.env.RELEASE_GATE_HOST ?? 'release-gate-host'
  const image = options.image ?? process.env.RELEASE_GATE_IMAGE ?? 'docker.m.daocloud.io/library/node:22-bookworm-slim'
  const extraArgs = (process.env.RELEASE_GATE_SSH ?? '').split(' ').filter((part) => part !== '')
  const container = 'acd-release-gate'
  const bootSeconds = options.bootSeconds ?? 60

  for (const dir of dirs) {
    if (!existsSync(resolve(dir, 'package.json'))) throw new Error(`${dir}: no package.json — run "node scripts/pack-npm.mjs" first`)
  }

  const tarballs = dirs.map((dir) => packDir(dir))
  for (const tgz of tarballs) log(`packed ${tgz.slice(root.length + 1)}`)

  try {
    log(`host ${host}, image ${image}, container ${container}`)
    ssh(host, extraArgs, `docker rm -f ${container} >/dev/null 2>&1; rm -rf /tmp/release-gate; mkdir -p /tmp/release-gate; true`)
    for (const tgz of tarballs) pushFile(host, extraArgs, tgz, `/tmp/release-gate/${basename(tgz)}`)
    const tools = toolsetFor(resolve(root, 'scripts/bootstrap.mjs'))
    for (const tool of tools) pushFile(host, extraArgs, tool, `/tmp/release-gate/${basename(tool)}`)
    log(`shipping bootstrap + ${String(tools.length - 1)} local module(s): ${tools.map((tool) => basename(tool)).join(', ')}`)

    ssh(host, extraArgs, `docker run -d --name ${container} ${image} sleep infinity >/dev/null && docker exec ${container} mkdir -p /opt/pkgs /opt/tools`)
    for (const tgz of tarballs) ssh(host, extraArgs, `docker cp /tmp/release-gate/${basename(tgz)} ${container}:/opt/pkgs/`)
    for (const tool of tools) ssh(host, extraArgs, `docker cp /tmp/release-gate/${basename(tool)} ${container}:/opt/tools/${basename(tool)}`)

    log('installing with bootstrap --demo (the part that has to survive)')
    const installLog = ssh(host, extraArgs, `docker exec ${container} sh -c "node /opt/tools/bootstrap.mjs --profile gate --source tarball:/opt/pkgs --demo 2>&1"`)
    const dumpConfig = ssh(host, extraArgs, `docker exec ${container} sh -c "dsh --profile gate --dump-config 2>&1"`)
    log(`booting dsh web for ${String(bootSeconds)}s`)
    ssh(host, extraArgs, `docker exec ${container} sh -c "timeout ${String(bootSeconds)} dsh --profile gate web > /tmp/gate-boot.log 2>&1; true"`)
    const bootLog = ssh(host, extraArgs, `docker exec ${container} cat /tmp/gate-boot.log`)

    const verdict = judgeGate({ installLog, dumpConfig, bootLog })
    if (!verdict.ok) {
      log('')
      log('GATE FAILED — do not publish:')
      for (const problem of verdict.problems) log(`  - ${problem}`)
      if (options.keep === true) log(`container ${container} kept for poking`)
      return { ...verdict, installLog, dumpConfig, bootLog }
    }
    log('gate passed: install, profile, boot and poll all clean on a fresh container')

    const macHost = options.macHost ?? process.env.RELEASE_GATE_MAC_HOST
    const requireMac = options.requireMac ?? process.env.RELEASE_GATE_REQUIRE_MAC === '1'
    const problems = [...verdict.problems]
    let macLog = ''
    if (macHost !== undefined && macHost !== '') {
      const staging = mkdtempSync(join(tmpdir(), 'acd-gate-'))
      for (const tgz of tarballs) copyFileSync(tgz, join(staging, basename(tgz)))
      try {
        macLog = runMacLeg({ host: macHost, extraArgs, tarballDir: staging, log, bootSeconds: options.macBootSeconds ?? 45 })
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
      const mac = judgeMacLeg({ log: macLog })
      problems.push(...mac.problems)
      if (mac.ok) log('macOS leg passed: install, boot, uninstall and no residue in the real ~/.dsh')
    } else if (requireMac) {
      problems.push('this release requires the macOS leg but RELEASE_GATE_MAC_HOST is unset')
    } else {
      log('macOS leg SKIPPED: RELEASE_GATE_MAC_HOST unset (the container only proves Linux)')
    }

    if (problems.length > 0) {
      log('')
      log('GATE FAILED — do not publish:')
      for (const problem of problems) log(`  - ${problem}`)
      return { ok: false, problems, installLog, dumpConfig, bootLog, macLog }
    }
    log('')
    log('gate passed: both legs — Linux container and macOS')
    return { ok: true, problems, installLog, dumpConfig, bootLog, macLog }
  } finally {
    // Tarballs of an unreleased version should not sit around on the build host.
    if (options.keep !== true) ssh(host, extraArgs, `docker rm -f ${container} >/dev/null 2>&1; rm -rf /tmp/release-gate; true`)
  }
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: node scripts/release-gate.mjs [--dry-run] [--keep] [--host <ssh-host>] [--image <docker-image>] [--seconds <n>]\n         [--mac <ssh-host>] [--mac-seconds <n>] [--require-mac]')
    return
  }
  const readArg = (name) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  const host = readArg('--host') ?? process.env.RELEASE_GATE_HOST ?? 'release-gate-host'
  const image = readArg('--image') ?? process.env.RELEASE_GATE_IMAGE ?? 'docker.m.daocloud.io/library/node:22-bookworm-slim'
  const dirs = [resolve(root, 'build/npm/agent-cron-dashboard'), resolve(root, 'build/npm/dsh-forge-gitcode')]

  const macHost = readArg('--mac') ?? process.env.RELEASE_GATE_MAC_HOST
  if (args.includes('--dry-run')) {
    for (const dir of dirs) console.log(`would pack ${dir.slice(root.length + 1)} and install it on ${host} (${image})`)
    console.log('steps: docker run -> bootstrap --demo -> dsh --dump-config -> dsh web 60s -> judgeGate')
    console.log(macHost === undefined ? 'macOS leg: skipped (no --mac / RELEASE_GATE_MAC_HOST)' : `macOS leg: ${macHost} — install, boot, uninstall, residue check`)
    return
  }

  const verdict = runGate({
    dirs,
    host,
    image,
    keep: args.includes('--keep'),
    bootSeconds: Number(readArg('--seconds') ?? '60'),
    macHost,
    requireMac: args.includes('--require-mac'),
    macBootSeconds: Number(readArg('--mac-seconds') ?? '45'),
  })
  process.exit(verdict.ok ? 0 : 1)
}

if (isMain(import.meta.url)) main()
