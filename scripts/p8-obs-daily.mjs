/**
 * P8 S4 observation window: one daily check of the installed profile.
 *
 * Usage:
 *   node scripts/p8-obs-daily.mjs --day <YYYYMMDD>   # default: today (local)
 *
 * The window reuses the profile S3④ installed (isolated HOME
 * `.omo/evidence/p8-master/e2e-s3-151343/home-data`, profile `p8s3`). In one
 * run the script:
 *
 *   1. binds the log head (`run head=<sha> branch=<br> dirty=0`) and refuses a
 *      dirty worktree (the daily form is clean-head only);
 *   2. reads the installed state off the profile itself — both packages in
 *      `dsh.profile.bundles`, both `link:` dependencies, both node_modules
 *      links resolving into `build/packages`, both bundle versions;
 *   3. boots the real `dsh` web host on that HOME with a `--patch` overlay that
 *      mounts `p8-obs-probe.mjs` (written into this day's scratch dir); the
 *      probe only *reads* the live Host `Config` list for the two package
 *      names and writes one JSON document — it never installs anything;
 *   4. exchanges the launch token for the auth cookie, then checks the
 *      workbench page: HTML 200 + title + the page's preload list carries
 *      `agent-cron-dashboard/client.js`, the preload batch serves 200 with the
 *      plugin registration, `/workbench/ui-snapshot.json` answers 200 with the
 *      workbench route header and the expected key set;
 *   5. writes the single `gate line=PASS|FAIL|UNAVAILABLE name=P8-OBS-INSTALL`
 *      judgment; when ≥5 usable days are on disk it appends
 *      `gate line=PASS name=P8-OBS-SUMMARY days=<n>`; the log always ends at
 *      one unique `EXIT rc=0` (rc states the script's own execution, never the
 *      day's availability).
 *
 * Fixed log: `.omo/evidence/p8-master/logs/p8-obs-<YYYYMMDD>.log`; scratch and
 * probe state under `.omo/evidence/p8-master/obs-<YYYYMMDD>/`. `../docs` is
 * never touched.
 */
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EVIDENCE = join(ROOT, '.omo', 'evidence', 'p8-master')
const PROFILE_HOME = join(EVIDENCE, 'e2e-s3-151343', 'home-data')
const PROFILE_NAME = 'p8s3'
const PROFILE_DIR = join(PROFILE_HOME, '.dsh', 'profiles', PROFILE_NAME)
const LOGS_DIR = join(EVIDENCE, 'logs')
const PACKAGES = ['agent-cron-dashboard', 'dsh-forge-gitcode']
const BUILD_ROOT = join(ROOT, 'build', 'packages')

const day = readDay()
const STAMP = day
const OUT_DIR = join(EVIDENCE, `obs-${STAMP}`)
const LOG = join(LOGS_DIR, `p8-obs-${STAMP}.log`)

/** Read `--day <YYYYMMDD>`; fall back to today in local time. */
function readDay() {
  const argv = process.argv.slice(2)
  const at = argv.indexOf('--day')
  if (at !== -1 && argv[at + 1] && /^\d{8}$/.test(argv[at + 1])) return argv[at + 1]
  const now = new Date()
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 10).replaceAll('-', '')
}

/** ISO instant with milliseconds and offset, the log's only clock. */
function now() {
  const date = new Date()
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const pad = (value) => String(Math.floor(Math.abs(value))).padStart(2, '0')
  return `${new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 23)}${sign}${pad(offset / 60)}:${pad(offset % 60)}`
}

/** Append one line to the fixed log. */
function append(line) {
  writeFileSync(LOG, `${line}\n`, { flag: 'a' })
}

/** Keep the log ending at exactly one `EXIT rc=` line. */
function writeExit(code) {
  const kept = readFileSync(LOG, 'utf8').split('\n').filter((line) => !line.startsWith('EXIT rc='))
  while (kept.length > 0 && kept.at(-1) === '') kept.pop()
  writeFileSync(LOG, `${kept.join('\n')}\nEXIT rc=${code}\n`, 'utf8')
}

/** Run git in this checkout and return trimmed stdout. */
function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
}

/** Sleep helper. */
function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

/** Read JSON with a named failure. */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** Relative-safe path display for log lines. */
function rel(path) {
  return path.startsWith(ROOT) ? path.slice(ROOT.length + 1) : path
}

/** The probe mounted through `--patch`; it only reads the live config list. */
function writeProbe(outFile) {
  const probe = `/**
 * P8 S4 observation probe (generated per day under .omo, never shipped).
 * Reads the live Host Config list for the two installed package names.
 */
import { writeFileSync } from 'node:fs'

export const name = 'p8-obs-probe'

const OUT = ${JSON.stringify(outFile)}
const PACKAGES = ${JSON.stringify(PACKAGES)}

function save(state) {
  writeFileSync(OUT, JSON.stringify(state, null, 2) + '\\n')
}

function reasonOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export function apply(ctx) {
  const state = { startedAt: new Date().toISOString(), stage: 'boot', packages: [] }
  save(state)
  ctx.inject(['cordisInspect', 'loader'], async (scope) => {
    try {
      const signal = new AbortController().signal
      const agent = { id: 'p8-obs-probe', session: undefined }
      // The Host Config provider registers a moment after the inspect
      // service exists; poll until it answers instead of failing on boot order.
      const readConfigs = async (name) => {
        const deadline = Date.now() + 30000
        for (;;) {
          try {
            return await scope.cordisInspect.query('host', 'Config', 'listConfigs', { name, offset: 0, limit: 100 }, agent, signal)
          } catch (error) {
            if (Date.now() > deadline) throw error
            await new Promise((resolveWait) => setTimeout(resolveWait, 1000))
          }
        }
      }
      for (const pkg of PACKAGES) {
        const page = await readConfigs(pkg)
        state.packages.push({
          name: pkg,
          total: page.total,
          entries: page.entries.map((entry) => ({ id: entry.id, name: entry.name, status: entry.status })),
        })
        save(state)
      }
      state.stage = 'done'
      save(state)
    } catch (error) {
      state.stage = 'failed'
      state.error = reasonOf(error)
      save(state)
    }
  })
}
`
  writeFileSync(join(OUT_DIR, 'obs-probe.mjs'), probe, 'utf8')
  writeFileSync(
    join(OUT_DIR, 'obs-overlay.yml'),
    `- insert:\n    - id: p8-obs-probe\n      name: ${join(OUT_DIR, 'obs-probe.mjs')}\n`,
    'utf8',
  )
}

/** Exchange the launch token for the cookie, then GET the page and routes. */
async function probePage(url, base) {
  const tokenResponse = await fetch(url, { redirect: 'manual' })
  const setCookies = typeof tokenResponse.headers.getSetCookie === 'function' ? tokenResponse.headers.getSetCookie() : []
  const cookie = (setCookies[0] ?? '').split(';')[0]
  append(`probe token exchange status=${tokenResponse.status} cookie=${cookie ? 'yes' : 'no'} at=${now()}`)
  if (!cookie) throw new Error('no auth cookie')

  const page = await fetch(`${base}/`, { headers: { cookie }, redirect: 'manual' })
  const html = await page.text()
  const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? 'none'
  const preload = /href="(plugins\/\?\?[^"]*agent-cron-dashboard[^"]*)"/.exec(html)?.[1]?.replaceAll('&amp;', '&') ?? ''
  append(`probe page html status=${page.status} bytes=${Buffer.byteLength(html)} title=${JSON.stringify(title)} registered=${preload ? 'yes' : 'no'} at=${now()}`)

  let batchStatus = 0
  let batchBytes = 0
  let batchId = 'no'
  if (preload) {
    const batchUrl = new URL(preload, `${base}/`).href
    const batch = await fetch(batchUrl, { headers: { cookie }, redirect: 'manual' })
    const body = await batch.text()
    batchStatus = batch.status
    batchBytes = Buffer.byteLength(body)
    batchId = body.includes('id: "agent-cron-dashboard"') ? 'yes' : 'no'
    append(`probe client bundle status=${batchStatus} bytes=${batchBytes} id=${batchId} at=${now()}`)
  } else {
    append('probe client bundle status=0 bytes=0 id=no (no preload entry) at=' + now())
  }

  const started = Date.now()
  let response
  let parseError = 'none'
  while (Date.now() - started < 20_000) {
    response = await fetch(`${base}/workbench/ui-snapshot.json`, { headers: { cookie }, redirect: 'manual' })
    if (response.status === 200) break
    await sleep(500)
  }
  const body = await response.text()
  let parsed = {}
  try {
    parsed = JSON.parse(body)
  } catch (error) {
    parseError = error instanceof Error ? error.message : String(error)
  }
  const route = response.headers.get('x-workbench-route') ?? 'unknown'
  append(
    `probe route http status=${response.status} content_type=${(response.headers.get('content-type') ?? 'none').split(';')[0]} bytes=${Buffer.byteLength(body)} route=${route} at=${now()}`,
  )
  const keys = ['community', 'fleet', 'ledger', 'events', 'missing']
  const missingKeys = keys.filter((key) => !(key in parsed))
  append(
    `probe snapshot keys=${keys.join(',')} shape=${missingKeys.length === 0 ? 'yes' : 'no'} missing=${missingKeys.join(',') || 'none'} parse=${parseError === 'none' ? 'ok' : 'bad'} at=${now()}`,
  )
  return {
    pageStatus: page.status,
    title,
    preload: preload !== '',
    batchStatus,
    batchBytes,
    batchId: batchId === 'yes',
    routeStatus: response.status,
    route,
    shape: missingKeys.length === 0 && parseError === 'none',
  }
}

/** Static installed-state read off the reused profile. */
function readInstalled() {
  const manifest = readJson(join(PROFILE_DIR, 'package.json'))
  const bundles = manifest?.dsh?.profile?.bundles ?? []
  const deps = manifest?.dependencies ?? {}
  const state = { bundles: [], deps: {}, links: {}, versions: {} }
  for (const pkg of PACKAGES) {
    state.bundles.push(bundles.includes(pkg))
    state.deps[pkg] = typeof deps[pkg] === 'string' && deps[pkg].startsWith('link:') ? 'link' : 'missing'
    const linkPath = join(PROFILE_DIR, 'node_modules', pkg)
    let target = 'missing'
    try {
      target = realpathSync(linkPath)
    } catch {
      target = 'missing'
    }
    const buildPath = join(BUILD_ROOT, pkg)
    state.links[pkg] = target === buildPath ? 'yes' : `no:${target}`
    try {
      state.versions[pkg] = readJson(join(buildPath, 'package.json')).version ?? 'none'
    } catch {
      state.versions[pkg] = 'none'
    }
  }
  append(
    `obs profile bundles=${PACKAGES.map((pkg, index) => `${pkg}:${state.bundles[index] ? 'yes' : 'no'}`).join(',')} deps=${PACKAGES.map((pkg) => `${pkg}:${state.deps[pkg]}`).join(',')} links=${PACKAGES.map((pkg) => `${pkg}:${state.links[pkg]}`).join(',')} versions=${PACKAGES.map((pkg) => `${pkg}:${state.versions[pkg]}`).join(',')} at=${now()}`,
  )
  return state
}

/** Boot the host on the reused profile; returns the child, url and boot log. */
function bootHost() {
  const overlay = join(OUT_DIR, 'obs-overlay.yml')
  const bootLog = join(OUT_DIR, 'boot.log')
  const bootFd = openSync(bootLog, 'w')
  const block = spawn('dsh', ['--profile', PROFILE_NAME, '--patch', overlay, '--no-open', '--port', '0'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: PROFILE_HOME,
      DSH_HOME: join(PROFILE_HOME, '.dsh'),
      PNPM_HOME: join(PROFILE_HOME, '.local', 'share', 'pnpm'),
      npm_config_cache: join(EVIDENCE, 'e2e-s3-151343', 'npm-cache'),
      P8_OBS_OUT: join(OUT_DIR, 'obs-probe.json'),
    },
    stdio: ['ignore', bootFd, bootFd],
  })
  return { block, bootLog, bootFd }
}

/** Wait for the launch URL in the boot log. */
async function waitUrl(bootLog, block, deadlineMs) {
  const started = Date.now()
  while (Date.now() - started < deadlineMs) {
    let text = ''
    try {
      text = readFileSync(bootLog, 'utf8')
    } catch {
      text = ''
    }
    const match = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]+)/.exec(text)
    if (match) return { url: match[0], base: `http://127.0.0.1:${match[1]}`, port: Number(match[1]) }
    if (block.exitCode !== null) return null
    await sleep(500)
  }
  return null
}

/** Wait for the probe's terminal stage. */
async function waitProbe(outFile, block, deadlineMs) {
  const started = Date.now()
  while (Date.now() - started < deadlineMs) {
    if (existsSync(outFile)) {
      try {
        const state = readJson(outFile)
        if (state.stage === 'done' || state.stage === 'failed') return state
      } catch {
        // partially written; keep waiting
      }
    }
    if (block.exitCode !== null) return null
    await sleep(500)
  }
  return null
}

/** Count usable days already on disk (one per log with a PASS install line). */
function usableDays() {
  let days = 0
  for (const name of readdirSync(LOGS_DIR)) {
    if (!/^p8-obs-\d{8}\.log$/.test(name)) continue
    const text = readFileSync(join(LOGS_DIR, name), 'utf8')
    if (text.includes('gate line=PASS name=P8-OBS-INSTALL')) days += 1
  }
  return days
}

/** Main run. */
async function main() {
  mkdirSync(LOGS_DIR, { recursive: true })
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(LOG, '', 'utf8')

  const head = git('rev-parse', 'HEAD')
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
  const dirty = git('status', '--porcelain').split('\n').filter((line) => line.trim() !== '').length
  append(`run head=${head} branch=${branch} dirty=${dirty}`)
  append(`run day=${day} command=${process.argv.map((part) => (part.includes(' ') ? JSON.stringify(part) : part)).join(' ')} started=${now()}`)
  if (dirty !== 0) {
    append('detail worktree dirty; the daily form binds dirty=0 and requires a clean head')
    writeExit(1)
    return 1
  }

  if (!existsSync(PROFILE_DIR) || !existsSync(PROFILE_HOME)) {
    append(`probe profile missing dir=${rel(PROFILE_DIR)} at=${now()}`)
    append('gate line=FAIL name=P8-OBS-INSTALL reason=profile-missing at=' + now())
    writeExit(0)
    return 0
  }

  // 1. Static installed state (the S3④ installation artifacts).
  const installed = readInstalled()
  const staticOk = PACKAGES.every(
    (pkg) => installed.bundles[PACKAGES.indexOf(pkg)] && installed.deps[pkg] === 'link' && installed.links[pkg] === 'yes',
  )

  // 2. Boot the host and read the live config rows (observation only).
  writeProbe(join(OUT_DIR, 'obs-probe.json'))
  const { block, bootLog, bootFd } = bootHost()
  const host = await waitUrl(bootLog, block, 60_000)
  append(`obs host boot url=${host ? `${host.base}/?token=redacted` : 'none'} pid=${block.pid} at=${now()}`)
  if (!host) {
    block.kill('SIGTERM')
    await sleep(1000)
    if (block.exitCode === null) block.kill('SIGKILL')
    try {
      closeSync(bootFd)
    } catch {
      // already closed with the child
    }
    append('detail host did not print its launch URL within 60s; the day is unavailable')
    append('gate line=UNAVAILABLE name=P8-OBS-INSTALL reason=host-unavailable at=' + now())
    writeExit(0)
    return 0
  }

  let page = null
  let pageError = ''
  try {
    page = await probePage(host.url, host.base)
  } catch (error) {
    pageError = error instanceof Error ? error.message : String(error)
    append(`detail page probe failed: ${pageError}`)
  }

  const probeState = await waitProbe(join(OUT_DIR, 'obs-probe.json'), block, 40_000)
  const inspectOk =
    probeState !== null &&
    PACKAGES.every((pkg) => {
      const row = probeState.packages?.find((entry) => entry.name === pkg)
      return Number(row?.total ?? 0) > 0 && row?.entries?.some((entry) => entry.name === pkg)
    })
  append(
    `obs inspect state=${probeState?.stage ?? 'missing'} rows=${PACKAGES.map((pkg) => {
      const row = probeState?.packages?.find((entry) => entry.name === pkg)
      return `${pkg}:${row ? `${row.total}(${row.entries.map((entry) => entry.status).join('|') || 'none'})` : 'missing'}`
    }).join(',')} at=${now()}`,
  )

  block.kill('SIGTERM')
  await sleep(2000)
  if (block.exitCode === null) block.kill('SIGKILL')
  try {
    closeSync(bootFd)
  } catch {
    // already closed with the child
  }

  const pageOk =
    page !== null &&
    page.pageStatus === 200 &&
    page.title !== 'none' &&
    page.preload &&
    page.batchStatus === 200 &&
    page.batchBytes > 0 &&
    page.batchId &&
    page.routeStatus === 200 &&
    page.shape

  const failures = []
  if (!staticOk) failures.push('install-static')
  if (!inspectOk) failures.push('install-live')
  if (!pageOk) failures.push(`page:${pageError || 'criteria'}`)

  if (failures.length === 0) {
    append(
      `gate line=PASS name=P8-OBS-INSTALL packages=2/2 static=yes live=yes page=200 snapshot=200 route=${page.route} at=${now()}`,
    )
  } else {
    append(`gate line=FAIL name=P8-OBS-INSTALL reason=${failures.join(',')} at=${now()}`)
  }

  // 3. Summary line only once ≥5 usable days exist (mother gate).
  const days = usableDays()
  if (days >= 5) {
    append(`gate line=PASS name=P8-OBS-SUMMARY days=${days} at=${now()}`)
  } else {
    append(`detail summary usable_days=${days} (>=5 required for P8-OBS-SUMMARY) at=${now()}`)
  }

  writeExit(0)
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    try {
      append(`detail script error: ${error instanceof Error ? error.message : String(error)}`)
      writeExit(1)
    } catch {
      // the log itself is unwritable; nothing else can be recorded
    }
    process.exitCode = 1
  })
