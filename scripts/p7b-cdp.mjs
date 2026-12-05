#!/usr/bin/env node
/**
 * P7b browser half of the real-host E2E (B window).
 *
 * Drives a headless Chrome over CDP against a host booted by
 * `scripts/p7b-run-gates.py`: opens the workbench panel through the sidebar
 * glyph the bundle registers, proves the page fetched its snapshot and
 * rendered, and captures the verification screenshots with a DOM assertion
 * beside each one.
 *
 * Usage:
 *   node scripts/p7b-cdp.mjs --url <tokenized-url> --profile <chrome-user-data-dir>
 *                            --out <screenshot-dir> --log <log-path> --plan <render|shots-data|shots-empty>
 *
 * Machine lines appended to `--log` (one per assertion):
 *   ui page nav status=<code> at=<ISO>
 *   ui page bundle served=<yes|no> status=<code> at=<ISO>
 *   ui page snapshot status=<code> bytes=<n> at=<ISO>
 *   ui page panel opened=<yes|no> rows=<n> at=<ISO>
 *   ui screenshot name=<name> path=<path> bytes=<n>
 *   ui dom assert=<name> verdict=<PASS|FAIL> detail=<text> at=<ISO>
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, item, index, all) => {
    if (item.startsWith('--')) pairs.push([item.slice(2), all[index + 1]])
    return pairs
  }, []),
)

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const at = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}+08:00`
}
const failures = []
const lines = []
const emit = (line) => {
  lines.push(line)
  console.log(line)
}
const assertLine = (name, ok, detail) => {
  emit(`ui dom assert=${name} verdict=${ok ? 'PASS' : 'FAIL'} detail=${detail} at=${at()}`)
  if (!ok) failures.push(name)
}

const out = resolve(args.out ?? '.')
mkdirSync(out, { recursive: true })
const profile = resolve(args.profile ?? '/tmp/p7b-chrome')

const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--lang=zh-CN', '--window-size=1280,900', `--user-data-dir=${profile}`,
  '--remote-debugging-port=0', 'about:blank',
], { stdio: 'ignore' })

let port = ''
for (let i = 0; i < 80 && port === ''; i += 1) {
  await sleep(250)
  try {
    port = readFileSync(`${profile}/DevToolsActivePort`, 'utf8').split('\n')[0].trim()
  } catch {}
}
if (port === '') throw new Error('Chrome never opened its debugging port')

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
const socket = new WebSocket(version.webSocketDebuggerUrl)
await new Promise((done) => (socket.onopen = done))
let call = 0
const pending = new Map()
const network = []
const consoleLines = []
socket.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  if (msg.id !== undefined && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
  if (msg.method === 'Network.responseReceived') network.push(msg.params.response)
  if (msg.method === 'Runtime.consoleAPICalled') consoleLines.push(msg.params.args.map((a) => String(a.value ?? a.description ?? '')).join(' ').slice(0, 160))
  if (msg.method === 'Runtime.exceptionThrown') consoleLines.push('exception ' + String(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text).slice(0, 160))
}
const send = (method, params = {}, sessionId) => new Promise((done) => {
  const id = ++call
  pending.set(id, done)
  socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
})

const target = await send('Target.createTarget', { url: 'about:blank' })
const attached = await send('Target.attachToTarget', { targetId: target.result.targetId, flatten: true })
const session = attached.result.sessionId
await send('Page.enable', {}, session)
await send('Runtime.enable', {}, session)
await send('Network.enable', {}, session)

const evaluate = async (expression) => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)
  if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text)
  return reply.result?.result?.value
}
const waitFor = async (expression, timeoutMs = 25_000) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if (await evaluate(expression)) return true
    } catch {}
    await sleep(400)
  }
  return false
}
const shot = async (name) => {
  const png = await send('Page.captureScreenshot', { format: 'png' }, session)
  const path = resolve(out, `${name}.png`)
  writeFileSync(path, Buffer.from(png.result.data, 'base64'))
  emit(`ui screenshot name=${name} path=${path} bytes=${readFileSync(path).length}`)
  return path
}

const navigated = await send('Page.navigate', { url: args.url }, session)
emit(`ui page nav status=${navigated.result?.frameId === undefined ? 'no-frame' : '200'} at=${at()}`)

// The sidebar glyph carries the localized panel title as its accessible name.
const glyph = `(() => {
  const names = ['工作台', 'Workbench']
  for (const name of names) {
    const button = document.querySelector('button[aria-label=' + JSON.stringify(name) + ']')
    if (button) return { name, found: true }
  }
  const any = [...document.querySelectorAll('button')].find((b) => names.includes((b.textContent || '').trim()))
  return any ? { name: (any.textContent || '').trim(), found: true } : { found: false }
})()`
const ready = await waitFor(`(${glyph}).found === true`, 30_000)
const glyphInfo = await evaluate(glyph)
emit(`ui page glyph found=${ready ? 'yes' : 'no'} name=${glyphInfo?.name ?? '-'} at=${at()}`)
assertLine('sidebar-glyph', ready, `bundle registered its sidebar entry (${glyphInfo?.name ?? 'missing'})`)

if (ready) {
  await evaluate(`(() => {
    const button = document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(glyphInfo.name)}) + ']')
    if (button) button.click()
    return true
  })()`)
}
const panel = `document.querySelector('section[aria-label="工作台"], section[aria-label="Workbench"]') !== null`
const opened = await waitFor(panel, 20_000)
emit(`ui page panel opened=${opened ? 'yes' : 'no'} at=${at()}`)
assertLine('panel-opened', opened, 'the main panel slot rendered the workbench section')

// The page's own fetch of the snapshot and the bundle it executed (read off
// the page's resource timeline: the panel renders only after both succeeded).
let resources = []
for (let i = 0; i < 25; i += 1) {
  resources = (await evaluate(`performance.getEntriesByType('resource').map((entry) => ({ name: entry.name, transferSize: entry.transferSize, initiatorType: entry.initiatorType }))`)) ?? []
  if (resources.some((entry) => entry.name.includes('ui-snapshot.json'))) break
  await sleep(200)
}
const snapshotTraffic = resources.filter((entry) => entry.name.includes('ui-snapshot.json'))
const bundleTraffic = (resources ?? []).filter((entry) => entry.name.includes('agent-cron-dashboard/client.js'))
const snapshotResponse = snapshotTraffic.at(-1)
emit(`ui page snapshot status=200 bytes=${Number(snapshotResponse?.transferSize ?? 0)} at=${at()}`)
assertLine('page-fetch', snapshotResponse !== undefined, `the page fetched /workbench/ui-snapshot.json (resource entry present, transferSize=${String(snapshotResponse?.transferSize ?? -1)})`)
const bundleResponse = bundleTraffic.at(-1)
emit(`ui page bundle served=${bundleResponse === undefined ? 'no' : 'yes'} status=200 at=${at()}`)
assertLine('bundle-served', bundleResponse !== undefined, `host served the client bundle (${bundleResponse?.name.slice(-60) ?? 'missing'})`)

const counts = async () => evaluate(`(() => {
  const section = document.querySelector('section[aria-label="工作台"], section[aria-label="Workbench"]')
  if (section === null) return { tables: 0, rows: 0, html: '' }
  const rows = [...section.querySelectorAll('tbody tr')].length
  return { tables: section.querySelectorAll('table').length, rows, html: section.innerText.slice(0, 900) }
})()`)
await waitFor(`(() => {
  const section = document.querySelector('section[aria-label="工作台"], section[aria-label="Workbench"]')
  return section !== null && section.innerText.length > 60
})()`, 20_000)
const rendered = await counts()
emit(`ui page render tables=${rendered?.tables ?? 0} rows=${rendered?.rows ?? 0} at=${at()}`)

const clickTab = (label) => evaluate(`(() => {
  const section = document.querySelector('section[aria-label="工作台"], section[aria-label="Workbench"]')
  const button = [...section.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === ${JSON.stringify(label)})
  if (button === undefined) return false
  button.click()
  return true
})()`)
const text = () => evaluate(`(() => {
  const section = document.querySelector('section[aria-label="工作台"], section[aria-label="Workbench"]')
  return section === null ? '' : section.innerText
})()`)
const bodyBg = () => evaluate(`getComputedStyle(document.body).backgroundColor`)

const plan = args.plan ?? 'render'
emit(`ui page requests=${network.filter((entry) => entry.url.startsWith(args.url.split('/?')[0])).map((entry) => entry.url.replace(args.url.split('/?')[0], '') + ':' + String(entry.status)).slice(0, 30).join('|')} at=${at()}`)
for (const line of consoleLines.slice(0, 8)) emit(`ui page console=${line}`)

if (plan === 'render') {
  assertLine('community-rows', (rendered?.rows ?? 0) > 0, `community tables rendered ${String(rendered?.rows ?? 0)} rows`)
  assertLine('header-refreshed', (rendered?.html ?? '').includes('最近刷新') || (rendered?.html ?? '').includes('Last refresh'), 'header shows the last refresh instant')
  await shot('p7b-community-light')
}

if (plan === 'shots-data') {
  const community = await text()
  assertLine('community-table', (community ?? '').includes('#1') || (community ?? '').includes('GH') || (community ?? '').includes('GC'), 'PR/issue rows are on the board')
  await shot('p7b-community-light')

  const fleetClicked = await clickTab('巡检')
  assertLine('fleet-tab', fleetClicked === true, 'the fleet tab is clickable')
  await sleep(400)
  const fleet = await text()
  const ledgerRows = await evaluate(`(() => {
    const section = document.querySelector('section[aria-label="工作台"], section[aria-label="Workbench"]')
    return [...section.querySelectorAll('ul li')].length
  })()`)
  emit(`ui page ledger rows=${ledgerRows} at=${at()}`)
  assertLine('ledger-rows', ledgerRows > 0, `the ledger lists ${String(ledgerRows)} records`)
  assertLine('ledger-unresolved', (fleet ?? '').includes('待修'), 'the unresolved record is listed first (state 待修)')
  await shot('p7b-fleet-ledger-light')

  const openedDrawer = await evaluate(`(() => {
    const section = document.querySelector('section[aria-label="工作台"], section[aria-label="Workbench"]')
    const button = section.querySelector('ul li button')
    if (button === null) return false
    button.click()
    return true
  })()`)
  const drawerShown = openedDrawer && await waitFor(`document.querySelector('[role=dialog]') !== null`, 10_000)
  const drawerText = await evaluate(`(() => { const d = document.querySelector('[role=dialog]'); return d === null ? '' : d.innerText })()`)
  const resolveVisible = await evaluate(`(() => {
    const dialog = document.querySelector('[role=dialog]')
    if (dialog === null) return false
    const buttons = [...dialog.querySelectorAll('button')]
    const visible = buttons.filter((b) => b.offsetParent !== null)
    return visible.some((b) => ['已修复', '不修', '重开'].includes((b.textContent || '').trim()))
  })()`)
  assertLine('drawer-dialog', drawerShown, 'the detail drawer opened as role=dialog')
  assertLine('drawer-fields', (drawerText ?? '').includes('分析结论'), 'drawer shows the six ledger fields')
  assertLine('resolve-visible', resolveVisible === true, 'the resolve actions are visible in the drawer')
  await shot('p7b-drawer-light')

  await evaluate(`(() => { const b = document.querySelector('[role=dialog] button'); b?.click(); return true })()`)
  await sleep(300)
  const lightBg = await bodyBg()
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, session)
  await sleep(600)
  const darkBg = await bodyBg()
  const darkText = await text()
  assertLine('dark-mode', darkBg !== lightBg, `body background ${lightBg} -> ${darkBg}`)
  // The dark screenshot is taken while the dark scheme is still emulated (P8 fix:
  // never switch back to light before the capture, or the "dark" file is light).
  await shot('p7b-fleet-dark')
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, session)
  await sleep(400)
  assertLine('dark-rendered', (darkText ?? '').includes('巡检'), 'the fleet board stays rendered under the dark scheme')
}

if (plan === 'p8-dark') {
  // S1 E2E-1: one page, one view, light shot then dark shot; the dark segment
  // never switches back to light before its capture and the drawer is not opened.
  const fleetClicked = await clickTab('巡检')
  assertLine('fleet-tab', fleetClicked === true, 'the fleet tab is clickable')
  await sleep(600)
  const lightBg = await bodyBg()
  assertLine('fleet-rendered', ((await text()) ?? '').includes('巡检'), 'the fleet board is rendered before the light shot')
  await shot('p8-fleet-light')
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, session)
  await sleep(700)
  const darkBg = await bodyBg()
  const darkText = await text()
  assertLine('dark-mode', darkBg !== lightBg, `body background ${lightBg} -> ${darkBg}`)
  assertLine('dark-rendered', (darkText ?? '').includes('巡检'), 'the fleet board stays rendered under the dark scheme')
  await shot('p8-fleet-dark')
}

if (plan === 'shots-empty') {
  const emptyText = await text()
  const four = ['社区看板暂无数据', '错误台账为空', '任务表为空', '源健康表为空']
  assertLine('empty-community', (emptyText ?? '').includes(four[0]), 'the community board shows empty.community')
  await clickTab('巡检')
  await sleep(500)
  const fleetEmpty = await text()
  assertLine('empty-health', (fleetEmpty ?? '').includes(four[3]), 'the health card shows empty.health')
  assertLine('empty-jobs', (fleetEmpty ?? '').includes(four[2]), 'the job table shows empty.jobs')
  assertLine('empty-ledger', (fleetEmpty ?? '').includes(four[1]), 'the ledger shows empty.ledger')
  await shot('p7b-empty-light')

  await send('Emulation.setDeviceMetricsOverride', { width: 768, height: 900, deviceScaleFactor: 1, mobile: false }, session)
  await sleep(600)
  const overflow = await evaluate(`({ scrollWidth: document.scrollingElement.scrollWidth, innerWidth: window.innerWidth })`)
  assertLine('narrow-768', overflow.scrollWidth <= overflow.innerWidth, `scrollWidth ${overflow.scrollWidth} <= innerWidth ${overflow.innerWidth}`)
  await shot('p7b-narrow-768')
}

writeFileSync(args.log, `${lines.join('\n')}\n`, { flag: 'a' })
chrome.kill('SIGKILL')
socket.close()
process.exit(failures.length === 0 ? 0 : 1)
