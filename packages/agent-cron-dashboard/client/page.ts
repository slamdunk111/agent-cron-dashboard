/**
 * The workbench page component and its pure tree builder (P7b).
 *
 * `buildPage` is a pure function of (snapshot, view state, dictionary) so every
 * layout branch — empty state, truncated segment, missing domain, open drawer,
 * copy outcome — is unit-testable without React. `createPage` is the thin
 * component: it owns the 30s fetch loop and hands the view state to the builder.
 */
import {
  PAGE_CAPS,
  PAGE_EVENT_LIMIT,
  collabScoped,
  collabIsActive,
  collabIsMainControl,
  cwdTail,
  filterEvents,
  filterIssue,
  filterJob,
  filterPr,
  lastEventOf,
  recordOf,
  reposOf,
  resolveCallText,
  segmentTruncated,
  sourcesOf,
  timelineOf,
  type CollabRow,
  type Filters,
  type JobRow,
  type UiSnapshot,
} from '../src/ui/data.ts'
import type { CampaignRow, CampaignStageRow } from '../src/ui/data.ts'
import { analysisKey, badgeTone, ciKey, formatAgo, formatClock, formatTime, platformLabel, prStateKey, repoLabel, rowUrl, scheduleText, stateKey, summarizeList } from '../src/ui/formats.ts'

/** The dictionary lookup the page uses (missing key falls back to English, then the key). */
export type Tr = (key: string) => string
/** `React.createElement` by another name. */
type H = (tag: string, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown
/** The four boards: PR list, issue list, the inspect room and the job detail. */
export type Tab = 'campaign' | 'community-pr' | 'community-issue' | 'fleet' | 'jobs'
/** The client-side view state the user drives. */
export interface ViewState {
  tab: Tab
  platform: string
  prState: string
  /** PR board: one repo name, or `all`. */
  prRepo: string
  issueState: string
  level: string
  note: string
  recordId: string | null
  copied: 'ok' | 'fail' | null
  jobSource: string
  jobStatus: string
  jobQuery: string
  /** Collab graph scope: only what runs now, or the whole archive too. */
  collabScope: 'active' | 'all'
}
/** One page render input. */
export interface PageInput {
  snapshot: UiSnapshot | null
  status: 'loading' | 'ok' | 'error'
  message: string | null
  view: ViewState
}
/** Callbacks the builder hangs on controls. */
export interface Actions {
  selectTab(tab: Tab): void
  setFilter(field: 'platform' | 'prState' | 'prRepo' | 'issueState' | 'level' | 'note' | 'jobSource' | 'jobStatus' | 'jobQuery' | 'collabScope', value: string): void
  openRecord(recordId: string): void
  closeRecord(): void
  copyResolve(action: string): void
}

/**
 * Fresh view state: both community boards open on `待修` (open) so the first
 * screen is the work still owed, never the merged/closed archive.
 */
export function initialView(): ViewState {
  return {
    tab: 'community-pr',
    platform: 'all',
    prState: 'open',
    prRepo: 'all',
    issueState: 'open',
    level: 'all',
    note: '',
    recordId: null,
    copied: null,
    jobSource: 'all',
    jobStatus: 'all',
    jobQuery: '',
    collabScope: 'active',
  }
}

/** Theme-token styles; a missing token only degrades the look (plan §3.8). */
const STYLES = {
  // P9 addendum 4: the fallback itself follows the theme, so a host without the
  // alias tokens no longer pins a light surface in dark mode (`light-dark()`).
  root: { background: 'var(--dsw-alias-fill-secondary, light-dark(#f7f8fa, #16181c))', color: 'var(--dsw-alias-font-primary, light-dark(#1b1f27, #e6e8ec))', colorScheme: 'light dark', borderRadius: 12, padding: 16, font: '13px/1.5 system-ui, sans-serif', minHeight: 0, overflow: 'auto' },
  header: { display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 12 },
  title: { fontSize: 20, fontWeight: 600, margin: 0 },
  muted: { color: 'var(--dsw-alias-font-secondary, #5b6472)', fontSize: 12 },
  warn: { color: 'var(--dsw-alias-state-warn-primary, #a15c00)', fontSize: 12 },
  badge: { border: '1px solid var(--dsw-alias-border-l3, #d8dbe0)', borderRadius: 8, padding: '1px 6px', fontSize: 11 },
  banner: { border: '1px solid var(--dsw-alias-state-error-primary, #c0392b)', color: 'var(--dsw-alias-state-error-primary, #c0392b)', borderRadius: 8, padding: 8, marginBottom: 12 },
  tabs: { display: 'flex', gap: 8, marginBottom: 12 },
  tab: { border: '1px solid var(--dsw-alias-border-l3, #d8dbe0)', background: 'transparent', borderRadius: 8, padding: '4px 12px', cursor: 'pointer' },
  activeTab: { border: '1px solid var(--dsw-alias-state-business-primary, #247bbf)', color: 'var(--dsw-alias-state-business-primary, #247bbf)', borderRadius: 8, padding: '4px 12px', cursor: 'pointer' },
  section: { marginBottom: 16 },
  sectionTitle: { fontSize: 14, fontWeight: 600, margin: '0 0 8px' },
  table: { width: '100%', minWidth: 860, borderCollapse: 'collapse', tableLayout: 'fixed' },
  tableWrap: { overflowX: 'auto', maxWidth: '100%' },
  cell: { borderBottom: '1px solid var(--dsw-alias-border-l3, #d8dbe0)', padding: '4px 8px', textAlign: 'left', verticalAlign: 'top', overflowWrap: 'anywhere' },
  rowButton: { background: 'transparent', border: 'none', padding: 0, color: 'inherit', cursor: 'pointer', textAlign: 'left', font: 'inherit' },
  drawer: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.28)', display: 'flex', justifyContent: 'flex-end' },
  panel: { width: 460, maxWidth: '100%', background: 'var(--dsw-alias-fill-primary, light-dark(#fff, #202329))', padding: 16, overflow: 'auto' },
  field: { display: 'flex', gap: 8, padding: '2px 0' },
  fieldKey: { minWidth: 96, color: 'var(--dsw-alias-font-secondary, #5b6472)' },
  timeline: { margin: '8px 0', paddingLeft: 12, borderLeft: '2px solid var(--dsw-alias-border-l3, #d8dbe0)' },
  controls: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 },
  // A one-line explanation under a board title (what a column actually measures).
  hint: { color: 'var(--dsw-alias-font-secondary, #5b6472)', fontSize: 12, margin: '0 0 8px' },
  input: { border: '1px solid var(--dsw-alias-border-l3, #d8dbe0)', borderRadius: 8, background: 'transparent', color: 'inherit', padding: '2px 8px', font: 'inherit' },
} as const

/** Small text node helper (keeps the tree builder readable). */
const txt = (h: H, tag: string, style: unknown, value: string, extra?: Record<string, unknown>): unknown => h(tag, { style, ...extra }, value)

/** Tone → badge colour (badgeTone's four buckets). */
function toneStyle(tone: string): Record<string, unknown> {
  if (tone === 'ok') return { color: 'var(--dsw-alias-state-success-primary, #1e8e3e)' }
  if (tone === 'bad') return { color: 'var(--dsw-alias-state-error-primary, #c0392b)' }
  if (tone === 'warn') return { color: 'var(--dsw-alias-state-warn-primary, #a15c00)' }
  return { color: 'var(--dsw-alias-font-secondary, #5b6472)' }
}

/** A cell that opens the PR/issue on its own platform (the repo+number column). */
function linkCell(h: H, label: string, href: string): unknown {
  return h('a', {
    href,
    target: '_blank',
    rel: 'noreferrer noopener',
    className: 'row-link',
    style: { color: 'var(--dsw-alias-state-business-primary, #247bbf)', textDecoration: 'underline' },
  }, label)
}

/**
 * Fleet source id → "host (what it measures)". Two sources can share a host
 * (`thunder-agent-status` and `thunder-cron`), and printing `thunder` twice
 * looked like a duplicate row.
 */
export function hostLabel(sourceId: string): string {
  if (sourceId.endsWith('-agent-status')) return `${sourceId.slice(0, -'-agent-status'.length)}（会话）`
  if (sourceId.endsWith('-cron')) return `${sourceId.slice(0, -'-cron'.length)}（定时任务）`
  if (sourceId.endsWith('-status')) return sourceId.slice(0, -'-status'.length)
  return sourceId
}

/** One table: a header row plus one row per cell array (scrolls, never squeezes). */
function tableOf(h: H, columns: readonly string[], rows: readonly unknown[][], tr: Tr, widths?: readonly number[]): unknown {
  void tr
  const widthOf = (index: number): Record<string, unknown> => (widths === undefined ? {} : { width: widths[index] ?? 120 })
  return h('div', { style: STYLES.tableWrap },
    h('table', { style: STYLES.table },
      h('thead', null, h('tr', null, ...columns.map((column, index) => h('th', { style: { ...STYLES.cell, ...widthOf(index) }, scope: 'col' }, column)))),
      h('tbody', null, ...rows.map((cells) => h('tr', null, ...cells.map((cell) => h('td', { style: STYLES.cell }, cell)))))
    )
  )
}

/** The per-segment "truncated" mark (shown when a segment reached its cap). */
function capMark(h: H, count: number, cap: number, tr: Tr): unknown {
  return segmentTruncated(count, cap) ? txt(h, 'span', STYLES.badge, tr('truncated.segment')) : null
}

/** Header: title, last refresh, the truncated mark and the missing-domain list. */
function headerOf(h: H, input: PageInput, tr: Tr): unknown {
  const { snapshot } = input
  return h('div', { style: STYLES.header },
    h('h2', { style: STYLES.title }, tr('title')),
    txt(h, 'span', STYLES.muted, `${tr('refreshed')}: ${snapshot === null ? '—' : `${formatTime(snapshot.at)}（${formatAgo(snapshot.at)}）`} · ${tr('autoRefresh')}`),
    snapshot !== null && snapshot.truncated ? txt(h, 'span', STYLES.badge, tr('truncated.events')) : null,
    snapshot !== null && snapshot.missing.length > 0 ? txt(h, 'span', STYLES.warn, `${tr('missingDomains')}: ${snapshot.missing.join(', ')}`) : null,
  )
}

/** Error banner: the snapshot fetch failed (or answered non-200). */
function bannerOf(h: H, input: PageInput, tr: Tr): unknown {
  return input.status === 'error' ? h('div', { style: STYLES.banner, role: 'alert' }, `${tr('error.readFailed')}: ${input.message ?? ''}`) : null
}

/** The four boards, in reading order (each owns its own filter bar). */
const TABS: ReadonlyArray<{ id: Tab; key: string }> = [
  { id: 'campaign', key: 'tab.campaign' },
  { id: 'community-pr', key: 'tab.communityPr' },
  { id: 'community-issue', key: 'tab.communityIssue' },
  { id: 'fleet', key: 'tab.fleet' },
  { id: 'jobs', key: 'tab.jobs' },
]

/** Tabs: community PR, community issue, the inspect room and the job detail. */
function tabsOf(h: H, view: ViewState, tr: Tr, actions: Actions): unknown {
  const tab = (id: Tab, key: string): unknown =>
    h('button', { type: 'button', style: view.tab === id ? STYLES.activeTab : STYLES.tab, 'aria-pressed': view.tab === id, onClick: () => actions.selectTab(id) }, tr(key))
  return h('div', { style: STYLES.tabs, role: 'tablist' }, ...TABS.map((entry) => tab(entry.id, entry.key)))
}

/** One labeled filter select. */
function filterOf(
  h: H,
  label: string,
  field: 'platform' | 'prState' | 'prRepo' | 'issueState' | 'level' | 'jobSource' | 'jobStatus',
  options: readonly string[],
  view: ViewState,
  tr: Tr,
  actions: Actions,
  labelOf?: (option: string) => string,
): unknown {
  const value = view[field]
  return h('label', { style: STYLES.muted }, `${label}:`,
    h('select', { value, onChange: (event: { target: { value: string } }) => actions.setFilter(field, event.target.value) },
      ...options.map((option) => h('option', { value: option }, option === 'all' ? tr('filters.all') : tr(labelOf === undefined ? `state.${option}` : labelOf(option))))))
}

/** One free-text filter input (the job board's keyword box). */
function searchOf(h: H, label: string, view: ViewState, tr: Tr, actions: Actions): unknown {
  return h('label', { style: STYLES.muted }, `${label}:`,
    h('input', {
      type: 'search',
      style: STYLES.input,
      value: view.jobQuery,
      placeholder: tr('filters.searchPlaceholder'),
      onChange: (event: { target: { value: string } }) => actions.setFilter('jobQuery', event.target.value),
    }))
}

/** Slice palette: a fixed order so the same repo keeps the same colour. */
const PIE_PALETTE = ['#247bbf', '#1e8e3e', '#c0392b', '#8e6b00', '#6b4fbb', '#0f8b8d', '#b25a00', '#5b6472', '#a0527b']

/** Group rows into slices by a key, biggest first, anything past `keep` folded into 其他. */
function slicesOf<T extends { readonly key: string }>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  keep = 8,
): { label: string; value: number }[] {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(keyOf(row), (counts.get(keyOf(row)) ?? 0) + 1)
  const sorted = [...counts].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
  const head = sorted.slice(0, keep).map(([label, value]) => ({ label, value }))
  const tail = sorted.slice(keep)
  if (tail.length > 0) head.push({ label: '__other__', value: tail.reduce((sum, entry) => sum + entry[1], 0) })
  return head
}

/**
 * One donut plus its legend: every slice is named with its count and share, so
 * the picture never has to be guessed ("哪个颜色是啥" is written down).
 */
const PIE_CARD: Record<string, unknown> = {
  border: '1px solid var(--dsw-alias-border-l3, #d8dbe0)',
  borderRadius: 10,
  padding: '8px 10px',
}

function pieOf(
  h: H,
  title: string,
  slices: readonly { label: string; value: number }[],
  colorOf: (index: number) => string,
  labelOf: (label: string) => string,
  tr: Tr,
): unknown {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0)
  if (total === 0) {
    return h('div', { style: { ...PIE_CARD, minWidth: 240 } },
      txt(h, 'div', { style: { fontWeight: 600, marginBottom: 4 } }, title),
      txt(h, 'div', STYLES.muted, tr('pie.empty')))
  }
  const arcs: unknown[] = []
  let offset = 0
  slices.forEach((slice, index) => {
    if (slice.value <= 0) return
    const pct = (slice.value / total) * 100
    arcs.push(h('circle', {
      cx: 21, cy: 21, r: 15.9155, fill: 'none',
      stroke: colorOf(index), 'stroke-width': 8, pathLength: 100,
      'stroke-dasharray': `${pct} ${100 - pct}`, 'stroke-dashoffset': -offset,
      transform: 'rotate(-90 21 21)',
    }))
    offset += pct
  })
  return h('div', { className: 'pie', style: { ...PIE_CARD, minWidth: 260 } },
    txt(h, 'div', { style: { fontWeight: 600, marginBottom: 6 } }, title),
    h('div', { style: { display: 'flex', gap: 12, alignItems: 'center' } },
      h('svg', { width: 110, height: 110, viewBox: '0 0 42 42', role: 'img', 'aria-label': title },
        h('circle', { cx: 21, cy: 21, r: 15.9155, fill: 'none', stroke: '#e6e8ec', 'stroke-width': 8 }),
        ...arcs,
        h('text', { x: 21, y: 22.4, 'text-anchor': 'middle', 'font-size': 6, fill: '#1f2329' }, String(total))),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12 } },
        ...slices.map((slice, index) => h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('span', { style: { width: 9, height: 9, borderRadius: 2, background: colorOf(index), display: 'inline-block', flexShrink: 0 } }),
          txt(h, 'span', null, `${labelOf(slice.label)} · ${String(slice.value)}（${String(Math.round((slice.value / total) * 1000) / 10)}%）`))))),
  )
}

/** The two pies a community board shows: where the rows live, and open vs closed. */
function communityPiesOf(
  h: H,
  rows: readonly { readonly key: string; readonly platform: string; readonly repo: string; readonly state: string }[],
  titleRepo: string,
  titleState: string,
  tr: Tr,
  stateLabelOf?: (state: string) => string,
): unknown {
  const repo = slicesOf(rows, (row) => `${row.platform === 'gitcode' ? 'GC' : 'GH'} ${row.repo}`)
  const stateOrder = ['open', 'merged', 'closed']
  const stateSlices = stateOrder
    .map((state) => ({ label: state, value: rows.filter((row) => row.state === state).length }))
    .filter((slice) => slice.value > 0)
  const stateColor = (index: number): string => {
    const state = stateSlices[index]?.label
    if (state === 'open') return 'var(--dsw-alias-state-success-primary, #1e8e3e)'
    if (state === 'merged') return 'var(--dsw-alias-state-business-primary, #247bbf)'
    return 'var(--dsw-alias-font-secondary, #5b6472)'
  }
  return h('div', { className: 'pie-row', style: { display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 } },
    pieOf(h, titleRepo, repo, (index) => PIE_PALETTE[index % PIE_PALETTE.length] ?? '#5b6472', (label) => label === '__other__' ? tr('pie.other') : label, tr),
    pieOf(h, titleState, stateSlices, stateColor, (label) => tr(stateLabelOf === undefined ? stateKey(label) : stateLabelOf(label)), tr))
}

/** Theme-safe text colours for the campaign board (light and dark both read). */
// 这里原本写 inherit，但 SVG 的 fill:inherit 继承的是 svg 元素的 fill（默认黑），
// 深色主题下整张图等于黑字黑底。改成显式取主题文字色。
const C_TEXT = 'var(--dsw-alias-font-primary, light-dark(#1b1f27, #e6e8ec))'
const C_SOFT = 'var(--dsw-alias-font-secondary, light-dark(#5b6472, #9aa4b2))'
const C_FAINT = 'var(--dsw-alias-font-tertiary, light-dark(#8a919c, #8b949e))'
const C_LINE = 'rgba(128, 128, 128, 0.35)'
const C_FILL = 'var(--dsw-alias-bg-secondary, transparent)'

/**
 * 工单默认 wallclock 是 30 分钟。超了就标红告警 —— 不催单、不 kill，
 * 卡住的步由主控自己处置（2026-12-11 owner 口径：不要乱杀无辜）。
 */
export const STAGE_BUDGET_SEC = 30 * 60

/** 这一格超预算几分钟；没超、已收口、没耗时数据一律 0。 */
export function overBudgetMinutes(
  stage: { status: string; spentSec: number | null },
  budgetSec: number = STAGE_BUDGET_SEC,
): number {
  const spent = stage.spentSec
  if (spent === null || !Number.isFinite(spent) || spent <= budgetSec) return 0
  if (stage.status !== 'running') return 0
  return Math.round((spent - budgetSec) / 60)
}

/** 猜出来的阶段落到六步里的哪一格。 */
const STAGE_HINT: Readonly<Record<string, string | null>> = {
  merge: 'pr',
  commit: 'pr',
  reportReview: 'report',
  reportAudit: 'report',
  dual: 'dual',
  review: 'review',
  impl: 'impl',
  nextBatch: 'plan',
  wrapup: null,
  stuck: null,
  lite: 'impl',
}

/** 会话最后几句话里能认出来的阶段，按出现位置取最后提到的那个。 */
const STAGE_RULES: readonly (readonly [string, RegExp])[] = [
  ['merge', /待合入|合入窗|等你合|等合|合入|已合入|merged|merge_requests|PR #|merge/iu],
  ['reportReview', /批报告[^。]{0,12}外审|报告外审|四读回|读回|复核|勘正|重派/u],
  ['reportAudit', /批报告|报告链/u],
  ['dual', /双精度|修订腿|两条腿|两腿|双腿/u],
  ['review', /外审|审核/u],
  ['impl', /实施|落码|写代码|改代码|动手|修复/u],
  ['nextBatch', /下一批|选批|收官|销账/u],
  ['wrapup', /候终态|在役|轮询|收尾段|链路在跑|等终态/u],
  ['stuck', /阻塞|卡住|卡了|怎么这么卡|被卡/u],
  ['commit', /提交|commit|push/iu],
  ['lite', /lite|打包|发码|OTP|包1|包2/iu],
]

/** What this session is doing right now, read off its own last words. */
function sessionStageOf(lead: CollabRow, tr: Tr): { key: string; label: string } {
  const text = `${lead.leadStageText ?? lead.leadLastSay ?? ''} ${lead.leadLastUser ?? ''}`.toLowerCase()
  // 一段话里同时提到「批报告」和「下一批」，说的是它走在批报告这一步；
  // 所以先认走到最远的那个词，同样远的再认说得晚的那句。
  const ORDER_OF: Readonly<Record<string, number>> = { plan: 0, dual: 1, review: 2, impl: 3, report: 4, pr: 5 }
  const rankOf = (key: string): number => {
    if (key === 'merge' || key === 'commit') return 5
    if (key === 'reportAudit' || key === 'reportReview') return 4
    return ORDER_OF[STAGE_HINT[key] ?? ''] ?? -1
  }
  let bestRank = -2
  let bestAt = -1
  let key = ''
  for (const [name, re] of STAGE_RULES) {
    const flags = re.flags.includes('i') ? 'gi' : 'g'
    const hits = [...text.matchAll(new RegExp(re.source, flags))]
    if (hits.length === 0) continue
    const at = hits[hits.length - 1].index ?? -1
    const rank = rankOf(name)
    if (rank > bestRank || (rank === bestRank && at > bestAt)) {
      bestRank = rank
      bestAt = at
      key = name
    }
  }
  // 它最后一句没提到任何一步，那就按「停在原地」报，不写「看不出」——说不出话本身也是一种状态。
  return key === '' ? { key: 'stuck', label: tr('campaign.stage.stuck') } : { key, label: tr(`campaign.stage.${key}`) }
}

/** 这批在干什么：开单那句的头一行，去掉符号，压到一行二十来字。 */
/** 一个会话自己那一批的交付件：每一步有哪些文件，谁判的，判成什么。 */
interface DigestItem { name: string; at: string; who: string | null; verdict: string | null; st?: string }
interface Digest { batch: string; title: string | null; summary?: string; kind?: string; steps: Record<string, DigestItem[]> }

function digestOf(lead: CollabRow): Digest | null {
  const raw = lead.leadDigest
  if (raw === null || raw === undefined || raw === '') return null
  try {
    const parsed = JSON.parse(raw) as Digest
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.steps !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

function sessionSummaryOf(lead: CollabRow, batch: string | null = null): string {
  // 概要要一句话看懂在干什么：挑第一句有中文、又不只是路径的话，砍到 22 字。
  const raw = `${lead.leadLastUser ?? ''}\n${lead.leadFirstPrompt ?? ''}\n${lead.leadTitle ?? ''}`
  const lines = raw
    .split('\n')
    .map((part) => part.trim().replace(/^[#>*\-\s]+/u, '').replace(/[`*_]/gu, ''))
    .map((part) => part.replace(/^(交接卡|下批提示词已就绪|查看历史会话|接续卡|omo 主控启动令|启动令|Ask|For you)[：:]\s*/iu, '').trim())
    .filter((part) => part !== '')
  const cjk = (part: string): boolean => /[\u4e00-\u9fff]/u.test(part)
  const pathy = (part: string): boolean => part.includes('/') || part.startsWith('~') || /\.[a-z]{2,4}$/iu.test(part)
  const title = (lead.leadTitle ?? '').replace(/[`*_]/gu, '').trim()
  const cwdTail = (lead.leadCwd ?? '').replace(/\/+$/, '').split('/').slice(-2).join('/')
  const line = lines.find((part) => cjk(part) && !pathy(part))
    ?? lines.find((part) => !pathy(part) && part.length > 4)
    ?? (title !== '' && !title.includes('/') && !title.startsWith('~') ? title : '')
    ?? cwdTail
    ?? ''
  const clean = (line === '' ? cwdTail : line).replace(/^[—\-·:：\s]+/u, '').trim()
  const head = batch === null ? '' : `${batch}：`
  const body = clean === '' ? '' : clean.length <= 22 ? clean : `${clean.slice(0, 22)}…`
  return `${head}${body}`
}

/** The colour of one discipline stage (its own verdict, not a guess). */
function stageTone(status: string): { color: string; background: string } {
  // 四种状态色，一种状态一个颜色，全页通用：绿=完成，蓝=在跑，橙=被退回/卡住，
  // 灰=没开始或看不出来。不要再给每种状态单独调一个色。
  if (status === 'done') return { color: STAGE_DONE, background: STAGE_DONE_BG }
  if (status === 'running') return { color: STAGE_RUN, background: STAGE_RUN_BG }
  if (status === 'undecided') return { color: STAGE_STUCK, background: STAGE_STUCK_BG }
  if (status === 'rejected' || status === 'stopped') return { color: STAGE_STUCK, background: STAGE_STUCK_BG }
  return { color: STAGE_IDLE, background: STAGE_IDLE_BG }
}


/** Approximate rendered width of a line, in px (CJK full-width, ASCII half). */
function textPx(text: string, size: number): number {
  let units = 0
  for (const ch of text) units += /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 1 : 0.56
  return units * size
}

/** Clip a line so it fits `max` px at `size`, with an ellipsis when cut. */
function clipPx(text: string, max: number, size: number): string {
  if (textPx(text, size) <= max) return text
  let out = ''
  for (const ch of text) {
    if (textPx(`${out}${ch}…`, size) > max) break
    out += ch
  }
  return `${out}…`
}

/**
 * OMO 状态机图 — one SVG, read top to bottom.
 *
 * Taken from the owner's own words: 一个状态流转图, 第一步干啥第二步干啥, 现在
 * 走到哪一步, 每一步走了多少轮、发现多少问题、是谁执行的, 外审的 GO 是外审给的
 * 还是你授权的, 实施是谁做的、多久, 批报告审了几轮、问题谁发现的, 最后 PR 链接与
 * 冲突. So the drawing is a state machine, not a list: 起始（Heavy 派单）→ 六个
 * 状态 → 三个判定菱形（P0 清零？/ GO？/ 批报告过？），判定不过就从左侧报批道
 * 退回写 plan，走过的边走实线，没走的边虚线，当前状态加一圈高亮。
 */
// 四色各走主题 token：浅色下的深绿/深蓝在黑底上糊成一片，交给 dsh 自己按主题取亮一点的值。
// 底色不再写死 rgba，用 color-mix 从前景色兑出来，深浅两边都跟着变。
const STAGE_DONE = 'var(--dsw-alias-state-success-primary, #1e8e3e)'
const STAGE_DONE_BG = 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #1e8e3e) 9%, transparent)'
const WALKED = new Set(['done', 'running', 'rejected', 'undecided'])
// 这些是占位词，不是执行者。写进「谁执行」等于撒谎。
const PLACEHOLDER_WHO = /^(待派|待定|未派|待派单|TBD|tbd|pending|PENDING)$/u
const STAGE_RUN = 'var(--dsw-alias-state-business-primary, #247bbf)'
const STAGE_RUN_BG = 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #247bbf) 12%, transparent)'
const STAGE_STUCK = 'var(--dsw-alias-state-warning-primary, #b06000)'
const STAGE_STUCK_BG = 'color-mix(in srgb, var(--dsw-alias-state-warning-primary, #b06000) 12%, transparent)'
const STAGE_IDLE = 'var(--dsw-alias-font-tertiary, #8a919c)'
const STAGE_IDLE_BG = 'color-mix(in srgb, var(--dsw-alias-font-tertiary, #8a919c) 8%, transparent)'

function campaignSvgOf(h: H, batch: CampaignRow, tr: Tr, snapshot: UiSnapshot, leads: CollabRow[] = [], note: string | null = null, signal: string | null = null, heading: { cwd: string; summary: string } | null = null, digest: Digest | null = null): unknown {
  const W = 1020
  const PAD = 22
  const LANE = 34
  const SPINE = 108
  const NODE_X = SPINE + 34
  const NODE_W = W - NODE_X - PAD
  const STAGE_H = 100
  const GAP = 30
  const textRoom = NODE_W - 28
  const plain = STAGE_IDLE
  const okColor = STAGE_DONE
  const warnColor = STAGE_STUCK
  const curColor = STAGE_RUN

  const current = batch.stages.find((stage) => stage.id === batch.current)
  const doneCount = batch.stages.filter((stage) => stage.status === 'done').length
  const STEP_ORDER = ['plan', 'dual', 'review', 'impl', 'report', 'pr']
  // 审出问题也算走到了这一步：双精度 REJECT 却报「第 1 步」，自己打自己。
  const walked = batch.stages.filter((stage) => WALKED.has(stage.status))
  const walkedLast = walked[walked.length - 1]
  // 步数只认「从头连续走下来」：中间缺一格就停在那之前。
  // 第 5 步没留记录、第 6 步却有 pr.md 时，对外说「走到第 4 步」，第 6 格单独标有产物。
  let contiguous = 0
  for (const stage of batch.stages) {
    if (WALKED.has(stage.status)) contiguous += 1
    else break
  }
  const baseStep = contiguous > 0 ? contiguous : 0
  // 它嘴上已经说到下一步（那一格标「按最后一句」），步数就得跟着走到那一步，
  // 否则会出现“走到第 5 步”配一个蓝色的第 6 格，自己打自己。
  const hintedRaw = signal !== null && signal === batch.current
    ? batch.stages.findIndex((stage) => stage.id === signal) + 1
    : 0
  // 只能往下一步跳一格；文本里说到第 6 步但第 5 步没产物时，不跟着跳。
  const hintedStep = hintedRaw > 0 && hintedRaw <= baseStep + 1 ? hintedRaw : 0
  const stepNo = typeof batch.stepNo === 'number' ? batch.stepNo : Math.max(baseStep, hintedStep)
  // 主控自己的状态: it is doing something only while a stage runs; a rejected
  // stage means the run is blocked waiting for 整改; nothing started is idle.
  const allDone = batch.stages.length > 0 && batch.stages.every((stage) => stage.status === 'done')
  const masterState = allDone ? 'done'
    : batch.stages.some((stage) => stage.status === 'running') ? 'running'
      : batch.stages.some((stage) => stage.status === 'rejected' || stage.status === 'stopped') ? 'blocked'
        : 'idle'
  const masterTone = masterState === 'done' ? { color: okColor, background: STAGE_DONE_BG }
    : masterState === 'running' ? { color: curColor, background: STAGE_RUN_BG }
      : masterState === 'blocked' ? { color: warnColor, background: STAGE_STUCK_BG }
        : { color: plain, background: STAGE_IDLE_BG }

  const shapes: unknown[] = []
  const edges: unknown[] = []
  const labels: unknown[] = []

  const arrow = (x1: number, y1: number, x2: number, y2: number, color: string, dashed = false): void => {
    edges.push(h('line', {
      x1, y1, x2, y2, stroke: color, 'stroke-width': 1.6,
      ...(dashed ? { 'stroke-dasharray': '5 4' } : {}),
      'marker-end': color === warnColor ? 'url(#campaign-arrow-warn)'
        : color === okColor ? 'url(#campaign-arrow-ok)'
          : color === curColor ? 'url(#campaign-arrow-run)'
            : 'url(#campaign-arrow)',
    }))
  }
  const edgeLabel = (x: number, y: number, text: string, color: string, anchor = 'start'): void => {
    labels.push(h('text', { x, y, 'text-anchor': anchor, 'font-size': 11.5, fill: color }, clipPx(text, 320, 11.5)))
  }

  // 起始状态: the 派单 that opened this batch, with the 主控's own state on top.
  if (batch.stages.length === 0) {
    // 这台机没写 主控台账：不画六段，也不猜它走到哪一步，只把它的产物摊开。
    const lines = (batch.evidence ?? []).slice(0, 5)
    const boxH = 40 + lines.length * 21
    const height = 8 + 84 + GAP + boxH + 14
    shapes.push(
      h('rect', { x: NODE_X, y: 8, width: NODE_W, height: 84, rx: 10, fill: STAGE_IDLE_BG, stroke: STAGE_IDLE, 'stroke-width': 1.6 }),
      h('text', { x: NODE_X + 26, y: 38, 'font-size': 15, 'font-weight': 700, fill: C_TEXT }, `OMO 主控 · ${batch.machine}`),
      h('text', { x: NODE_X + 26, y: 60, 'font-size': 12.5, fill: C_TEXT }, clipPx(`${tr('campaign.noLedger')} · ${tr('campaign.ledgerAge')} ${formatTime(batch.updatedAt)}（${formatAgo(batch.updatedAt)}）`, textRoom - 120, 12.5)),
      h('text', { x: NODE_X + 26, y: 78, 'font-size': 11.5, fill: plain }, clipPx(batch.file, textRoom - 120, 11.5)),
      h('rect', { x: NODE_X + NODE_W - 128, y: 26, width: 112, height: 26, rx: 13, fill: STAGE_IDLE_BG, stroke: STAGE_IDLE }),
      h('text', { x: NODE_X + NODE_W - 72, y: 43, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 600, fill: STAGE_IDLE }, tr('campaign.master.inferred')),
    )
    const boxY = 8 + 84 + GAP
    const boxShapes: unknown[] = [
      h('rect', { x: NODE_X, y: boxY, width: NODE_W, height: boxH, rx: 10, fill: 'none', stroke: STAGE_IDLE, 'stroke-width': 1.2, 'stroke-dasharray': '6 4' }),
      h('text', { x: NODE_X + 16, y: boxY + 24, 'font-size': 13, 'font-weight': 700, fill: C_TEXT }, tr('campaign.evidenceTitle')),
    ]
    lines.forEach((line, index) => {
      boxShapes.push(h('text', { x: NODE_X + 16, y: boxY + 46 + index * 21, 'font-size': 11.5, fill: plain }, clipPx(line, textRoom, 11.5)))
    })
    return h('svg', {
      viewBox: `0 0 ${String(W)} ${String(height)}`,
      width: '100%',
      role: 'img',
      'aria-label': `${tr('tab.campaign')} ${batch.machine}`,
      style: { maxWidth: '100%', height: 'auto', display: 'block' },
    }, ...edges, ...shapes, ...boxShapes, ...labels)
  }

  // 头三行就是这张图的标题：先报工作目录，再一句话说它在做什么，最后才是走到第几步。
  // 台账批没记工作目录时，别把台账文件名当目录往标题上贴。
  const headCwd = heading === null
    ? (batch.file.includes('/') ? batch.file : `${tr('campaign.batchLabel')} ${batch.batch}`)
    : heading.cwd
  const headSummary = heading === null ? batch.batch : heading.summary
  // 这一步的名字就取第 stepNo 格，别再拿「最后一个有件的格子」——那会出现
  // 「走到第 1 步 · 提交 PR」这种自己打自己的标题。
  const stepName = stepNo > 0 ? batch.stages[stepNo - 1]?.label : undefined
  const stepLine = `${tr('campaign.progress')} ${String(stepNo)} ${tr('campaign.stepUnit')} · ${stepName === undefined ? tr('campaign.notStarted') : stepName}`
  shapes.push(
    h('rect', { x: NODE_X, y: 8, width: NODE_W, height: 84, rx: 10, fill: masterTone.background, stroke: masterTone.color, 'stroke-width': 1.8 }),
    h('text', { x: NODE_X + 26, y: 36, 'font-size': 14, 'font-weight': 700, fill: C_TEXT }, clipPx(`${tr('campaign.cwd')} ${headCwd === '' ? '—' : headCwd}`, textRoom - 130, 14)),
    h('text', { x: NODE_X + 26, y: 58, 'font-size': 12.5, fill: C_TEXT }, clipPx(headSummary === '' ? tr('campaign.summaryNone') : headSummary, textRoom - 130, 12.5)),
    h('text', { x: NODE_X + 26, y: 78, 'font-size': 11.5, fill: plain }, clipPx(`${stepLine} · ${tr('campaign.ledgerAge')} ${formatTime(batch.updatedAt)}（${formatAgo(batch.updatedAt)}）`, textRoom - 120, 11.5)),
    h('rect', { x: NODE_X + NODE_W - 128, y: 26, width: 112, height: 26, rx: 13, fill: masterTone.background, stroke: masterTone.color }),
    h('text', { x: NODE_X + NODE_W - 72, y: 43, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 600, fill: masterTone.color }, stepNo === 0 ? tr('campaign.notStarted') : `${tr('campaign.stepWord')} ${String(stepNo)} ${tr('campaign.stepUnit')}`),
  )

  if (note !== null) {
    shapes.push(h('text', { x: NODE_X + 26, y: 8 + 84 + 20, 'font-size': 11.5, fill: plain }, clipPx(note, textRoom, 11.5)))
  }

  let y = 8 + 84 + GAP + (note === null ? 0 : 22)
  const planCenterY = y + STAGE_H / 2
  let lastBottom = 8 + 84
  let lastColor = plain
  let lastSolid = true

  // 判定菱形: only where the discipline actually decides (双精度 / 外审 / 批报告).
  const decisionOf = (id: string): { question: string } | null => {
    if (id === 'dual') return { question: tr('campaign.decideDual') }
    if (id === 'review') return { question: tr('campaign.decideReview') }
    if (id === 'report') return { question: tr('campaign.decideReport') }
    return null
  }

  batch.stages.forEach((stage, index) => {
    // 没台账的会话，只能按它最后一句指到的那一格：那一格标「按最后一句」，其余照旧没记。
    // 一张图只许有一个「当前」：它嘴上说到第几步，走位也最多停在那格，不能两格都亮。
    const hinted = signal !== null && stage.id === signal && stage.status === 'pending' && stage.id === batch.current
    const shown = hinted ? 'running' : stage.status
    // 没开始的格子高度按行数给，别让底下一行「旧件」跑出框外面去压住下一格。
    const thin = shown === 'pending' || shown === 'skipped'
    const stageH = thin
      ? (stage.evidence === null ? 56 : 66)
      : stage.id === 'pr' && batch.prs.length > 0 ? STAGE_H + 18 : STAGE_H
    const tone = stageTone(shown)
    // 「当前」只标在还没走完的那一步；第 6 格已有产物但前面缺步时，它是 done，不再标当前。
    const isCurrent = stage.id === batch.current && stage.status === 'running'
    const issues: string[] = []
    if (stage.p0 > 0) issues.push(`P0 ${String(stage.p0)}`)
    if (stage.p1 > 0) issues.push(`P1 ${String(stage.p1)}`)
    if (stage.p2 > 0) issues.push(`P2 ${String(stage.p2)}`)
    if (stage.p3 > 0) issues.push(`P3 ${String(stage.p3)}`)
    const total = stage.p0 + stage.p1 + stage.p2 + stage.p3
    const executors = stage.executors.filter((name) => !PLACEHOLDER_WHO.test(name))
    const executor = executors.length === 0 ? tr('campaign.unrecorded') : executors.join('、')
    const findings = total === 0 ? tr('campaign.issuesNone') : `${String(total)} ${tr('campaign.issuesUnit')}（${issues.join(' · ')}）`
    // 超预算只标红：跑超的步由主控自己收口，看板不催单、不杀进程。
    const overMin = overBudgetMinutes({ status: stage.status, spentSec: stage.spentSec })
    const meta = [
      stage.rounds > 0 ? `${tr('campaign.rounds')} ${String(stage.rounds)}` : null,
      stage.rows > 0 ? `${tr('campaign.rows')} ${String(stage.rows)} 条` : null,
      stage.spentSec === null ? null : `${tr('campaign.spent')} ${String(Math.round(stage.spentSec / 60))} 分钟`,
      overMin > 0 ? `${tr('campaign.overBudget')} ${String(overMin)} 分钟` : null,
      // 时间只在证据/交付件那行出现一次，同一格不摆两个时间。
      null,
      stage.id === 'review' && stage.status === 'done' ? (stage.ownerGo ? tr('campaign.goOwner') : tr('campaign.goReview')) : null,
    ].filter((text): text is string => text !== null).join(' · ')

    // 三行照旧摆着：谁干的、判成什么、交付件是哪几个。有文件才说，没有才写「没记」。
    const items: DigestItem[] = digest === null ? [] : (digest.steps[stage.id] ?? [])
    // 只认这一轮最新的那件：旧的上一轮产物（11 小时前的 doubao-cli）不能混进「谁执行」。
    // 主证据优先取「带判词」的那件：主控自己写的追踪日志更新，会把 REJECT 顶掉。
    const primary = items.find((entry) => String(entry.verdict ?? '') !== '') ?? (items.length > 0 ? items[0] : null)
    const who = primary?.who ?? ''
    const verdicts = primary?.verdict ?? ''
    const files = items.map((entry) => entry.name).slice(0, 2).join('、')
    const planOwner = stage.id === 'plan' ? tr('campaign.stageOwner') : ''
    const execLine = who !== ''
      ? `${tr('campaign.executor')}：${who}`
      : planOwner !== '' ? `${tr('campaign.executor')}：${planOwner}`
        : stage.executors.length > 0 ? `${tr('campaign.executor')}：${executor}` : `${tr('campaign.executor')}：${tr('campaign.notRecorded')}`
    const hasVerdictStep = stage.id === 'dual' || stage.id === 'review' || stage.id === 'report'
    const issueLine = verdicts !== ''
      ? `${tr('campaign.verdict')}：${verdicts}`
      : items.length > 0 || !hasVerdictStep ? null
        : total > 0 ? `${tr('campaign.issues')}：${findings}` : `${tr('campaign.issues')}：${tr('campaign.notRecorded')}`

    shapes.push(
      h('rect', {
        x: NODE_X, y, width: NODE_W, height: stageH, rx: 10,
        fill: tone.background, stroke: overMin > 0 ? warnColor : tone.color, 'stroke-width': overMin > 0 || isCurrent ? 2.6 : 1.2,
      },
      h('title', null, `${stage.label}｜${tr(`campaign.status.${stage.status}`)}\n${tr('campaign.executor')}：${executor}\n${tr('campaign.issues')}：${findings}\n${meta}${stage.evidence === null ? '' : `\n${tr('campaign.evidence')}：${stage.evidence}`}`)),
      h('text', { x: NODE_X + 16, y: y + (shown === 'pending' ? 34 : 27), 'font-size': 14, 'font-weight': 700, fill: C_TEXT }, `${String(index + 1)} · ${clipPx(stage.label, textRoom - 240, 14)}`),
      isCurrent ? h('text', { x: NODE_X + NODE_W - 96, y: y + 27, 'text-anchor': 'end', 'font-size': 11.5, 'font-weight': 700, fill: curColor }, tr('campaign.current')) : null,
      h('text', { x: NODE_X + NODE_W - 14, y: y + (stage.status === 'pending' ? 34 : 27), 'text-anchor': 'end', 'font-size': 12, 'font-weight': 600, fill: tone.color }, hinted ? tr('campaign.hinted')
        : stage.status === 'skipped' && index >= stepNo ? tr('campaign.status.pending')
          : tr(`campaign.status.${stage.status}`)),
      // 跑超的步压一行红字在右上：看得见、点得着，但不改状态、不催单。
      overMin > 0 ? h('text', { x: NODE_X + NODE_W - 14, y: y + 43, 'text-anchor': 'end', 'font-size': 11, 'font-weight': 700, fill: warnColor }, `⚠ ${tr('campaign.overBudget')} ${String(overMin)} 分钟`) : null,
      // 没开始的段只留状态，不铺三行「台账未记」。
      thin ? null : h('text', { x: NODE_X + 16, y: y + 50, 'font-size': 12.5, fill: C_TEXT }, clipPx(execLine, textRoom, 12.5)),
      thin || issueLine === null ? null : h('text', { x: NODE_X + 16, y: y + 69, 'font-size': 12.5, fill: C_TEXT }, clipPx(issueLine, textRoom, 12.5)),
      h('text', { x: NODE_X + 16, y: y + (thin ? 48 : 88), 'font-size': 11, fill: plain }, clipPx(
        files !== ''
          ? `${tr('campaign.deliverable')} ${items.filter((entry) => entry.name !== '').map((entry) => `${entry.name}（${entry.at}）`).slice(0, 2).join('、')}`
          : stage.evidence === null ? meta : `${shown === 'pending' ? '' : `${meta}${meta === '' ? '' : ' · '}`}${tr('campaign.evidence')} ${stage.evidence}`, NODE_W - 36, 11)),
    )

    // The PR links ride on the last state, with their state and conflict.
    if (stage.id === 'pr' && stage.status !== 'pending' && batch.prs.length > 0) {
      let x = NODE_X + 16
      for (const entry of batch.prs.slice(0, 6)) {
        const hits = (snapshot.community.pr ?? []).filter((row) => row.number === entry.number)
        const hit = hits.length === 1 ? hits[0] : undefined
        const text = `PR #${String(entry.number)}${hit === undefined ? '' : `（${tr(prStateKey(hit.state, hit.draft))}${hit.mergeability === 'conflicting' ? ` · ${tr('state.conflicting')}` : ''}）`}`
        const width = textPx(text, 12)
        if (x + width > NODE_X + NODE_W - 16) break
        shapes.push(entry.url === null
          ? h('text', { x, y: y + stageH - 8, 'font-size': 12, fill: curColor }, text)
          : h('a', { href: entry.url, target: '_blank', rel: 'noreferrer' }, h('text', { x, y: y + stageH - 8, 'font-size': 12, fill: curColor, 'text-decoration': 'underline' }, text)))
        x += width + 16
      }
    }

    const decision = decisionOf(stage.id)
    const reached = stage.status !== 'pending'
    const passed = stage.status === 'done'
    const rejected = stage.status === 'rejected' || stage.status === 'stopped'
    const downColor = passed ? okColor : rejected ? warnColor : plain
    // box bottom → next: a decision node sits on the spine inside a taller gap
    arrow(SPINE, lastSolid ? lastBottom + 2 : lastBottom, SPINE, y - 4, lastColor, !lastSolid)

    if (decision !== null) {
      const diaHalfW = 68
      const diaHalfH = 30
      const diaCx = SPINE
      const diaY = y + stageH + 20 + diaHalfH
      shapes.push(
        h('polygon', {
          points: `${String(diaCx)},${String(diaY - diaHalfH)} ${String(diaCx + diaHalfW)},${String(diaY)} ${String(diaCx)},${String(diaY + diaHalfH)} ${String(diaCx - diaHalfW)},${String(diaY)}`,
          fill: rejected ? 'rgba(214,140,0,0.16)' : passed ? 'rgba(30,142,62,0.14)' : 'rgba(138,145,156,0.10)',
          stroke: rejected ? warnColor : passed ? okColor : plain,
          'stroke-width': 1.4,
        }),
        h('text', { x: diaCx, y: diaY + 4, 'text-anchor': 'middle', 'font-size': 11.5, fill: rejected ? warnColor : passed ? okColor : plain }, decision.question),
      )
      arrow(SPINE, y + stageH + 2, SPINE, diaY - diaHalfH - 2, downColor)
      // 菱形 → 下一状态（走「是」）: the next stage draws this arrow itself,
      // from the diamond's bottom vertex, so the run of arrows never doubles up.
      const nextY = diaY + diaHalfH + 34
      // the downward exit is the 是 branch; 否 leaves sideways into the 报批道
      if (passed) edgeLabel(SPINE + 10, diaY + diaHalfH + 18, tr('campaign.verdictYes'), okColor)
      if (!passed && !rejected) edgeLabel(SPINE + 10, diaY + diaHalfH + 18, tr('campaign.verdictUnknown'), plain)
      if (stage.id === 'review' && passed) {
        const passLabel = stage.ownerGo ? tr('campaign.goOwner') : tr('campaign.goReview')
        edgeLabel(SPINE + 10, diaY + diaHalfH + 34, `GO：${passLabel}`, okColor)
      }
      if (rejected) {
        // 否 → 左侧报批道 → 回到写 plan
        edges.push(h('path', {
          d: `M ${String(diaCx - diaHalfW)} ${String(diaY)} L ${String(LANE)} ${String(diaY)} L ${String(LANE)} ${String(planCenterY)} L ${String(NODE_X - 3)} ${String(planCenterY)}`,
          fill: 'none', stroke: warnColor, 'stroke-width': 1.4, 'stroke-dasharray': '6 4',
          'marker-end': 'url(#campaign-arrow-warn)',
        }))
        edgeLabel(LANE + 6, planCenterY - 8, `${tr('campaign.verdictNo')} · ${tr('campaign.revise')}`, warnColor)
      }
      lastBottom = diaY + diaHalfH + 2
      lastColor = rejected ? plain : downColor
      lastSolid = !rejected
      y = nextY + GAP
      return
    }

    lastBottom = y + stageH
    lastColor = passed ? okColor : reached ? downColor : plain
    lastSolid = reached
    y += stageH + GAP
  })

  // 终态
  const endY = lastBottom + GAP
  // 到了 PR 且 PR 有东西 = 这批活干完了、只剩合并；不能因为第 6 格还在跑就说「六步没走完」。
  const delivered = allDone
  const reachedEnd = batch.stages.length > 0
    && ['done', 'running'].includes(batch.stages[batch.stages.length - 1].status)
  const endTone = delivered ? { color: okColor, background: 'rgba(30,142,62,0.14)' } : { color: plain, background: 'rgba(138,145,156,0.10)' }
  arrow(SPINE, lastSolid ? lastBottom + 2 : lastBottom, SPINE, endY - 4, delivered ? okColor : lastColor, !lastSolid)
  shapes.push(
    h('rect', { x: NODE_X, y: endY, width: NODE_W, height: 52, rx: 8, fill: endTone.background, stroke: endTone.color, 'stroke-width': 1.6 }),
    h('text', { x: NODE_X + 24, y: endY + 24, 'font-size': 13.5, 'font-weight': 700, fill: endTone.color }, delivered ? tr('campaign.endDone') : reachedEnd ? tr('campaign.endMerge') : tr('campaign.endOpen')),
    h('text', { x: NODE_X + 24, y: endY + 42, 'font-size': 11.5, fill: plain }, clipPx(delivered ? tr('campaign.endDoneNote') : reachedEnd || allDone ? tr('campaign.endWaitMerge') : tr('campaign.endOpenNote'), textRoom, 11.5)),
  )
  const height = endY + 52 + 12

  // 这台机的主控会话全部画进图里：一个会话一行，放在六步之上。
  const LEAD_H = 64
  const LEAD_GAP = 8
  const leadShapes: unknown[] = []
  if (leads.length > 0) {
    leadShapes.push(h('text', { x: SPINE - 12, y: 20, 'text-anchor': 'end', 'font-size': 11.5, fill: plain }, tr('campaign.leadTitle')))
    leads.forEach((lead, index) => {
      const top = 30 + index * (LEAD_H + LEAD_GAP)
      const live = collabIsActive(lead)
      const stateWord = tr(stateKey(lead.leadState))
      const color = live ? STAGE_RUN : /^(done|completed)$/i.test(lead.leadState) ? STAGE_DONE : STAGE_STUCK
      const title = lead.leadTitle ?? lead.leadFirstPrompt ?? lead.leadId
      const cwd = lead.leadCwd ?? ''
      const at = lead.leadLastActivityAt === null ? '' : `${formatTime(lead.leadLastActivityAt)}（${formatAgo(lead.leadLastActivityAt)}）`
      leadShapes.push(
        h('rect', { x: NODE_X, y: top, width: NODE_W, height: LEAD_H, rx: 8, fill: 'transparent', stroke: color, 'stroke-width': live ? 1.8 : 1.1 }),
        h('text', { x: SPINE - 12, y: top + 26, 'text-anchor': 'end', 'font-size': 11, fill: plain }, `主控 ${String(index + 1)}`),
        h('text', { x: SPINE - 12, y: top + 44, 'text-anchor': 'end', 'font-size': 11, fill: live ? STAGE_RUN : color }, live ? tr('campaign.sessionRunning') : stateWord),
        h('text', { x: NODE_X + 14, y: top + 25, 'font-size': 12.5, 'font-weight': 600, fill: C_TEXT }, clipPx(title, NODE_W - 250, 12.5)),
        h('text', { x: NODE_X + 14, y: top + 45, 'font-size': 11, fill: plain }, clipPx(`${stateWord} · ${cwd === '' ? '—' : cwd}`, NODE_W - 250, 11)),
        h('text', { x: NODE_X + NODE_W - 14, y: top + 45, 'text-anchor': 'end', 'font-size': 11, fill: plain }, at),
        h('title', null, `${title}\n${stateWord} · ${cwd === '' ? '—' : cwd}\n${at}`),
      )
    })
    leadShapes.push(h('text', { x: SPINE - 12, y: 30 + leads.length * (LEAD_H + LEAD_GAP) + 18, 'text-anchor': 'end', 'font-size': 11.5, fill: plain }, tr('campaign.batchTitle')))
  }
  const pad = leads.length === 0 ? 0 : 30 + leads.length * (LEAD_H + LEAD_GAP) + 34
  const totalHeight = height + pad

  return h('svg', {
    viewBox: `0 0 ${String(W)} ${String(totalHeight)}`,
    width: '100%',
    role: 'img',
    'aria-label': `${tr('tab.campaign')} ${batch.batch}`,
    style: { maxWidth: '100%', height: 'auto', display: 'block' },
  },
  h('defs', null,
    h('marker', { id: 'campaign-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
      h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: plain })),
    h('marker', { id: 'campaign-arrow-warn', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
      h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: warnColor })),
    h('marker', { id: 'campaign-arrow-ok', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
      h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: okColor })),
    h('marker', { id: 'campaign-arrow-run', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
      h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: curColor }))),
  ...leadShapes,
  h('g', { transform: `translate(0 ${String(pad)})` }, ...edges, ...shapes, ...labels))
}

/** 作战全景图: the owner's execution discipline, one stage at a time, from 主控台账. */
function campaignOf(h: H, snapshot: UiSnapshot, tr: Tr): unknown {
  const batches = snapshot.campaign ?? []
  const head = h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('tab.campaign')),
    txt(h, 'p', STYLES.hint, tr('campaign.hint')))
  if (batches.length === 0) {
    return h('div', null, head, txt(h, 'p', STYLES.muted, tr('campaign.empty')))
  }
  const blockOf = (row: CampaignRow, leads: CollabRow[] = []): unknown => {
    const rowCurrent = row.stages.find((stage) => stage.id === row.current)
    const rowDone = row.stages.filter((stage) => stage.status === 'done').length
    // 没台账的机器，SVG 里已经有主控和文件清单，别再套一层同样的抬头。
    const banner = row.inferred === true ? null : h('div', { style: { border: `1px solid ${C_LINE}`, borderRadius: 10, padding: '12px 14px', marginBottom: 12, background: C_FILL } },
      h('div', { style: { display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' } },
        h('strong', { style: { fontSize: 15 } }, row.batch),
        h('span', { style: { color: C_SOFT } }, tr('campaign.machine').replace('{machine}', row.machine)),
        h('span', { style: { color: C_SOFT } }, `${tr('campaign.progress')} ${String(rowDone)}/${String(row.stages.length)}`)),
      h('div', { style: { marginTop: 6, color: C_TEXT } },
          `${tr('campaign.now')}：${rowCurrent === undefined ? row.current : rowCurrent.label}`,
          rowCurrent === undefined ? null : h('span', { style: { ...stageTone(rowCurrent.status), marginLeft: 8, padding: '1px 8px', borderRadius: 10, fontSize: 12 } }, tr(`campaign.status.${rowCurrent.status}`))),
      h('div', { style: { marginTop: 4, color: C_SOFT, fontSize: 12 } },
        `${tr('campaign.ledgerAge')} ${formatTime(row.updatedAt)}（${formatAgo(row.updatedAt)}）· ${tr('campaign.rows')} ${String(row.rows)} ${tr('campaign.rowsUnit')} · ${row.file}`))

    const prune = row.revise.length === 0 ? null : h('div', { style: { marginTop: 4, marginBottom: 10, fontSize: 12, color: C_SOFT } },
      `${tr('campaign.revise')}（${String(row.revise.length)}）：` + row.revise.slice(0, 3).map((entry) => `${entry.at !== null && !entry.text.startsWith(entry.at) ? `${entry.at} ` : ''}${entry.text.slice(0, 70)}`).join('；'))

    return h('div', null, banner, prune,
      h('div', { style: { marginTop: 6, border: `1px solid ${C_LINE}`, borderRadius: 10, padding: '6px 8px', overflowX: 'auto' } },
        campaignSvgOf(h, row, tr, snapshot, leads)))
  }

  const ordered = [...batches].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  const known = ['gmk', 'thunder', 'macmini']
  // 一台机可能只有会话、没有台账（也没新产物）：它照样得在这张图上有一块。
  const machines = [...new Set([
    ...ordered.map((row) => row.machine.trim()),
    ...(snapshot.collab ?? []).filter((row) => collabIsMainControl(row)).map((row) => row.machine.trim()),
  ])]
  const rank = (machine: string): number => {
    const index = known.indexOf(machine.trim().toLowerCase())
    return index === -1 ? known.length : index
  }
  machines.sort((left, right) => rank(left) - rank(right) || left.localeCompare(right))

  // 台账只记「按纪律在走」的批；机器上还挂着一堆主控会话，也得进这张图，
  // 否则四五个 OMO 会话在跑，全景上只剩一个批次。
  // 每台机的主控会话：在跑的排前面，停住但没走完的跟着，收口的放最后。
  const leadsOf = (machine: string): CollabRow[] => {
    const rows = (snapshot.collab ?? []).filter((row) =>
      row.machine.trim().toLowerCase() === machine.trim().toLowerCase() && collabIsMainControl(row))
    const open = rows.filter((row) => collabIsActive(row))
    const stopped = rows.filter((row) => !collabIsActive(row) && !/^(done|completed)$/i.test(row.leadState))
    const closed = rows.filter((row) => !collabIsActive(row) && /^(done|completed)$/i.test(row.leadState))
    const ordered = [...open.sort((a, b) => String(b.leadLastActivityAt ?? '').localeCompare(String(a.leadLastActivityAt ?? ''))), ...stopped, ...closed]
    // 同一个工作目录只画一条：谁在跑留谁，都不在跑就留最后说话的那条。
    // 上一批收口后被「到 PR 恒留」规则拽着，和新批并排出现，看着像两个仓在同时干。
    const keyOf = (row: CollabRow): string => String(row.leadCwd ?? '').replace(/\/+$/, '')
    const kept: CollabRow[] = []
    for (const row of ordered) {
      const at = kept.findIndex((other) => keyOf(other) === keyOf(row))
      if (at === -1) {
        kept.push(row)
        continue
      }
      const old = kept[at]
      const better = collabIsActive(row) !== collabIsActive(old)
        ? collabIsActive(row)
        : String(row.leadLastActivityAt ?? '') > String(old.leadLastActivityAt ?? '')
      if (better) kept[at] = row
    }
    return kept
  }


  // 会话没有台账时，照样把六步画出来，只是每格都是「没记」：图在，位置在，
  // 谁在跑、跑到哪一步说不出来就说不知道。
  // 六步的名字从任何一条有台账的批里拿；一条都没有就用固定的六步。
  // 六步的 id 是固定的，名字也只用自己的：台账里那套 S0-S6 编号跟这里对不上，
  // 混用会让「走到第几步」和格子对不起来。
  const stageLabels = [
        { id: 'plan', label: tr('campaign.stageName.plan') },
        { id: 'dual', label: tr('campaign.stageName.dual') },
        { id: 'review', label: tr('campaign.stageName.review') },
        { id: 'impl', label: tr('campaign.stageName.impl') },
        { id: 'report', label: tr('campaign.stageName.report') },
        { id: 'pr', label: tr('campaign.stageName.pr') },
  ]
  // 会话自己盘里落下的东西，按六步归类：不是猜的，每一步背后都有文件和时间。
  const evidenceOf = (lead: CollabRow): Map<string, { n: number; at: string }> => {
    const out = new Map<string, { n: number; at: string }>()
    const raw = lead.leadStageEvidence
    if (raw === null || raw === undefined || raw === '') return out
    for (const part of raw.split('|')) {
      const [id, count, ms] = part.split(':')
      const stamp = Number(ms)
      if (id === undefined || count === undefined || !Number.isFinite(stamp)) continue
      out.set(id, { n: Number(count), at: new Date(stamp).toISOString() })
    }
    return out
  }
  // 走位优先认会话自己说的话；它不说，就认盘里走到最远的那一步（有文件为证）。
  const ORDER = ['plan', 'dual', 'review', 'impl', 'report', 'pr']
  const blankRow = (lead: CollabRow, hint: string | null): CampaignRow => {
    const ev = evidenceOf(lead)
    const dig = digestOf(lead)
    // 有交付件才算走过这一步：台账产物、.omo 里的 plan/评审笔记/回执都算。
    const has = (id: string): boolean => ev.has(id) || (dig !== null && (dig.steps[id]?.length ?? 0) > 0)
    let furthest = ''
    for (const id of ORDER) {
      if (!has(id)) continue
      furthest = id
    }
    // 中间断了（比如 plan、PR 有东西，双精度/外审/实施/批报告都没留）就停在断点前，
    // 不能因为最后一步有个旧文件就说它走到第 6 步。
    if (furthest === '' && ORDER.some((id) => has(id))) furthest = ORDER.find((id) => has(id)) ?? ''
    // 它自己说在走第 6 步，但第 4、5 步一个文件都没有，那就是「说到第 6 步」而已：
    // 走位最多只能比已有产物多一格，不能跳过没留下东西的步。
    const furthestIdx = ORDER.indexOf(furthest)
    const hintIdx = hint === null ? -1 : ORDER.indexOf(hint)
    const newest = hintIdx < 0
      ? furthest
      : furthestIdx < 0 ? (hint as string) : ORDER[Math.min(Math.max(hintIdx, furthestIdx), furthestIdx + 1)] ?? (hint as string)
    const stages: CampaignStageRow[] = stageLabels.map((entry) => {
        const found = ev.get(entry.id)
        const items = dig === null ? [] : (dig.steps[entry.id] ?? [])
        const idx = ORDER.indexOf(entry.id)
        const stale = furthestIdx >= 0 && idx > furthestIdx
        const hasAfter = ORDER.slice(idx + 1).some((later) => has(later))
        // 前面缺了一格还往后走，后面的产物只能算「有东西」，不能算「当前这一步」。
        const gapIdx = ORDER.findIndex((id) => !has(id))
        const afterGap = gapIdx >= 0 && idx > gapIdx
        const raw = !has(entry.id)
          ? (hasAfter ? 'skipped' : 'pending')
          : stale || afterGap ? (afterGap ? 'done' : 'pending') : entry.id === newest ? 'running' : 'done'
        // 有产物不等于过：双精度/外审/批报告的末轮判词是 REJECT，这一步就是「审出问题」，
        // 不能画成绿色的「已完成」（2026-12-10 主控 1 外审 REJECT 却显示绿的）。
        const latest = items.length > 0 ? String(items[0].verdict ?? '') : ''
        const judged = entry.id === 'dual' || entry.id === 'review' || entry.id === 'report'
        // 未定谳是「审了但没给结论」，不是「审出问题」：两件事不能共用一句话和一个颜色。
        // 台账说「停线」就是停线：不能因为格子有件就画成绿色已完成。
        const declared = String(items[0]?.st ?? '')
        const status = declared === 'stopped' && raw !== 'pending'
          ? 'stopped'
          : raw === 'done' && judged && latest.includes('未定谳')
          ? 'undecided'
          : raw === 'done' && judged && /reject|驳回|不通过/i.test(latest) ? 'rejected' : raw
        return {
          id: entry.id, label: entry.label, status, rows: 0, rounds: 0,
          p0: 0, p1: 0, p2: 0, p3: 0, executors: [], at: found === undefined ? null : found.at,
          spentSec: null,
          evidence: (items.length > 0
            ? `${String(items.length)} ${tr('campaign.evidenceUnit')} · ${items[0].at}`
            : found === undefined ? null : `${String(found.n)} ${tr('campaign.evidenceUnit')} · ${formatTime(found.at)}`) === null
            ? null
            : `${stale ? `${tr('campaign.priorPiece')} · ` : ''}${
              items.length > 0
                ? `${String(items.length)} ${tr('campaign.evidenceUnit')} · ${items[0].at}`
                : found === undefined ? '' : `${String(found.n)} ${tr('campaign.evidenceUnit')} · ${formatTime(found.at)}`
            }`,
          ownerGo: false,
        }
      })
    // 连续走下来的步数：停线/未开工那格把后面截断，徽标和图不再各说各话。
    let stepNo = 0
    for (const row of stages) {
      if (WALKED.has(row.status)) stepNo += 1
      else break
    }
    const hopIdx = hint === null ? -1 : ORDER.indexOf(hint)
    if (hopIdx >= 0 && hopIdx <= stepNo) stepNo = Math.max(stepNo, hopIdx + 1)
    return {
      sourceId: lead.sourceId,
      machine: lead.machine,
      batch: dig !== null && dig.batch !== '' ? dig.batch : (lead.leadTitle ?? lead.leadFirstPrompt ?? lead.leadId).slice(0, 56),
      file: lead.leadCwd ?? '',
      current: newest,
      updatedAt: lead.leadLastActivityAt ?? new Date().toISOString(),
      ageHours: null,
      rows: 0,
      stages,
      stepNo,
      revise: [],
      prs: [],
    }
  }

  // 这条会话走到第几步：按六步顺序数连续的产物，中间断了就停在断点前。
  const stepLabelOf = (lead: CollabRow, stageKey: string): string => {
    const dig = digestOf(lead)
    const ev = evidenceOf(lead)
    let index = 0
    for (const id of ORDER) {
      const has = ev.has(id) || (dig !== null && (dig.steps[id]?.length ?? 0) > 0)
      if (has) index = ORDER.indexOf(id) + 1
    }
    // 它最后一句已经说到下一步，徽标也跟着走，别和图里那个蓝格错位。
    const hint = STAGE_HINT[stageKey]
    const hintIndex = hint === undefined || hint === null ? 0 : ORDER.indexOf(hint) + 1
    const shown = Math.max(index, hintIndex)
    return shown === 0 ? tr('campaign.notStarted') : `${tr('campaign.stepWord')} ${String(shown)} ${tr('campaign.stepUnit')}`
  }

  const sections = machines.map((machine) => {
    const rows = ordered.filter((row) => row.machine.trim() === machine)
    const leads = leadsOf(machine)
    // 只画还在场的：在跑、停住没走完。收口的会话不占版面。
    const recent = (lead: CollabRow): boolean => {
      const at = lead.leadLastActivityAt
      return at !== null && Date.now() - Date.parse(at) < 6 * 3600 * 1000
    }
    const home = (lead: CollabRow): boolean => /^\/(home|Users)\/[^/]+$/u.test((lead.leadCwd ?? '').replace(/\/+$/, ''))
    // 在场 = 没按执行纪律走完。在跑、等外部、卡住、停止心跳的，一律算在场；
    // 只有已经收口（六步都走完或会话 done 且走到提交 PR）的才撤下去。
    const finished = (lead: CollabRow): boolean => {
      const ev = evidenceOf(lead)
      const dig = digestOf(lead)
      let furthest = ''
      for (const id of ORDER) {
        const has = ev.has(id) || (dig !== null && (dig.steps[id]?.length ?? 0) > 0)
        if (has) furthest = id
      }
      const closed = /^(done|completed|archived)$/i.test(lead.leadState ?? '')
      // 到了提交 PR 就是待合入，人还在等，一直是活的，别撤。
      if (furthest === 'pr') return false
      // 会话已经收口、又过了六小时还没动，说明这条线被放下了（关掉或作废），不占版面。
      const at = lead.leadLastActivityAt
      const stale = at === null || Date.now() - Date.parse(at) > 6 * 3600 * 1000
      if (closed && stale) return true
      // 没标 closed 但两天没写过一个字、也不在跑：两个月前留下的旧会话，
      // 不是「停在这」，是早就散了，直接撤下，别拿它冒充当前主控。
      const running = /^(running|active|working|busy)$/i.test(lead.leadState ?? '')
      const veryStale = at === null || Date.now() - Date.parse(at) > 48 * 3600 * 1000
      return !running && veryStale
    }
    const kept = leads.filter((lead) => !home(lead) && !finished(lead))
    // 同一个工作目录可能有好几个会话（重启、重开），只画最近活动的那一个。
    const byCwd = new Map<string, CollabRow>()
    for (const lead of kept) {
      const key = (lead.leadCwd ?? lead.leadId).replace(/\/+$/, '')
      const seen = byCwd.get(key)
      if (seen === undefined) byCwd.set(key, lead)
      else if (Date.parse(lead.leadLastActivityAt ?? '') > Date.parse(seen.leadLastActivityAt ?? '')) byCwd.set(key, lead)
    }
    const live = [...byCwd.values()]
      .sort((a, b) => Date.parse(b.leadLastActivityAt ?? '') - Date.parse(a.leadLastActivityAt ?? ''))
    const head = h('div', { style: { display: 'flex', gap: 10, alignItems: 'baseline', margin: '22px 0 6px', flexWrap: 'wrap' } },
      h('strong', { style: { fontSize: 15 } }, machine),
      h('span', { style: { color: C_SOFT, fontSize: 12 } },
        `${String(live.length)} ${tr('campaign.leadUnit')} · ${String(rows.length)} ${tr('campaign.batchUnit')}`),
      null)

    const graphs = live.map((lead, index) => {
      const recent = `${lead.leadLastSay ?? ''} ${lead.leadLastUser ?? ''}`.toLowerCase()
      const hit = rows.find((row) => row.inferred !== true && row.batch.length >= 4 && recent.includes(row.batch.toLowerCase()))
      const stage = sessionStageOf(lead, tr)
      const cwd = (lead.leadCwd ?? '').replace(/\/+$/, '')
      // 有盘上证据（digest）就按证据画；台账行只在盘上什么都没有时才用。
      // 台账是旧的、状态常缺，拿它顶替盘证就会出现「第 1 步」配「台账没写状态」。
      const campaignRow = hit !== undefined && digestOf(lead) === null
        ? hit
        : blankRow(lead, STAGE_HINT[stage.key] ?? null)
      // 徽标步数与图内一致：从头数连续的 done/running，缺口就停。
      const stepIndex = typeof campaignRow.stepNo === 'number' ? campaignRow.stepNo : 0
      const at = lead.leadLastActivityAt === null ? '' : `${formatTime(lead.leadLastActivityAt)}（${formatAgo(lead.leadLastActivityAt)}）`
      const liteText = `${lead.leadTitle ?? ''} ${lead.leadFirstPrompt ?? ''} ${lead.leadLastUser ?? ''} ${lead.leadLastSay ?? ''}`
      // 轻派单还是重派单，先信台账写的 kind，没有台账才退回去猜目录名。
      const declaredKind = (digestOf(lead)?.kind ?? '').toLowerCase()
      const lite = declaredKind === 'light'
        || (declaredKind === '' && (/lite|打包|npm|publish|双包|发码/i.test(liteText)
          || /(^|[-_])ut[-_]?fix($|[-_/])/i.test((lead.leadCwd ?? '').split('/').pop() ?? '')))
      const reachedId = [...campaignRow.stages].reverse().find((stage) => WALKED.has(stage.status))?.id
      const liteReach = reachedId === undefined
        ? tr('campaign.notStarted')
        : `${tr('campaign.progress')} ${tr(`campaign.stageName.${reachedId}`)}`
      const badgeStepId = campaignRow.stages[stepIndex - 1]?.id ?? campaignRow.current
      const stageBadge = lite
        ? tr('campaign.liteTag')
        : stepIndex === 0
          ? tr('campaign.notStarted')
          : `${tr('campaign.stepWord')} ${String(stepIndex)} ${tr('campaign.stepUnit')}${badgeStepId === '' ? '' : ` · ${tr(`campaign.stageName.${badgeStepId}`)}`}`
      const quiet = (row: CollabRow): boolean => {
        const stamp = row.leadLastActivityAt
        return stamp === null || Date.now() - Date.parse(stamp) > 10 * 60 * 1000
      }
      const head = h('div', { style: { marginTop: index === 0 ? 6 : 20 } },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
          h('span', { style: { fontSize: 12, fontWeight: 600, color: C_TEXT } }, `${tr('campaign.lead')} ${String(index + 1)}`),
          h('span', { style: { fontSize: 11, color: STAGE_RUN, border: `1px solid ${STAGE_RUN}`, borderRadius: 8, padding: '0 6px' } }, stageBadge),
          h('span', { style: { fontSize: 11.5, color: C_SOFT, flex: '1 1 auto' } }, at),
          null),
        lite ? h('div', { style: { marginTop: 4, border: `1px solid ${C_LINE}`, borderRadius: 10, padding: '10px 14px' } },
          h('div', { style: { fontSize: 14, fontWeight: 700, color: C_TEXT } }, `${tr('campaign.cwd')} ${cwd === '' ? '—' : cwd}`),
          h('div', { style: { fontSize: 12.5, color: C_TEXT, marginTop: 3 } }, sessionSummaryOf(lead)),
          // 轻派单不画六步，但得说清它到哪了：只写「轻派单」等于什么都不说。
          h('div', { style: { fontSize: 11.5, color: C_SOFT, marginTop: 3 } }, `${tr('campaign.liteSkip')} · ${tr('campaign.batchLabel')} ${digestOf(lead)?.batch ?? '—'} · ${liteReach}`)) : null,
        lead.leadLastSay === null ? null : h('div', { title: lead.leadLastSay, style: { fontSize: 11, color: C_SOFT, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${tr('campaign.lastSay')} ${lead.leadLastSay.slice(0, 78)}`))
      if (lite) {
        return h('div', null, head)
      }
      return h('div', null, head,
        h('div', { style: { border: `1px solid ${C_LINE}`, borderRadius: 10, padding: '6px 8px', overflowX: 'auto', marginTop: 4 } },
          campaignSvgOf(h, campaignRow, tr, snapshot, [], hit === undefined ? null : `${tr('campaign.leadOnBatch')} ${hit.batch}`,
            hit !== undefined && digestOf(lead) === null ? STAGE_HINT[stage.key] ?? null : null,
            { cwd, summary: (digestOf(lead)?.summary || '').trim() !== '' ? String(digestOf(lead)?.summary) : (digestOf(lead)?.title ?? sessionSummaryOf(lead, hit === undefined ? null : hit.batch)) },
            digestOf(lead))))
    })

    // 按台账看批次：只列真有台账的批。推断出来的批在上面每个会话里已经画过一遍了。
    // 会话已经画过的批不要再按台账画一遍：同一批出现两次，还带一份没有工作目录的副本。
    const covered: string[] = (snapshot.collab ?? [])
      .filter((row) => row.machine.trim().toLowerCase() === machine.trim().toLowerCase())
      .map((row) => {
        const dg = digestOf(row)
        return dg === null ? '' : dg.batch
      })
    const flat = (text: string): string => text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
    const seenBatch = (name: string): boolean => {
      const key = flat(name)
      return key !== '' && covered.some((other) => {
        const otherKey = flat(other)
        return otherKey !== '' && (key === otherKey || key.startsWith(otherKey) || otherKey.startsWith(key))
      })
    }
    // 这台机的会话已经逐条画过实时状态了：再画一遍旧台账批，只会多出「走到第 0/6」这种僵尸块。
    const ledgerRows = graphs.length > 0
      ? []
      : rows.filter((row) => row.inferred !== true && !seenBatch(row.batch))
    const rest = ledgerRows.length === 0
      ? null
      : h('details', { style: { marginTop: 12, border: `1px solid ${C_LINE}`, borderRadius: 10, padding: '8px 12px' } },
        h('summary', { style: { cursor: 'pointer', fontSize: 12.5, color: C_TEXT } }, `${tr('campaign.byLedger')} ${String(ledgerRows.length)} ${tr('campaign.batchUnit')}`),
        h('div', { style: { marginTop: 8 } }, ledgerRows.map((row) => h('div', { style: { marginBottom: 10 } }, blockOf(row)))))

    return h('div', null, head, graphs.length === 0 ? txt(h, 'p', STYLES.muted, tr('campaign.noLead')) : null, ...graphs, rest)
  })


  return h('div', null,
    head,
    ...sections,
    h('div', { style: { marginTop: 10, fontSize: 11.5, color: C_SOFT } }, tr('campaign.legend')))
}

/** Community · PR: its own filters, defaulting to what still waits on me. */
function communityPrOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const pr = filterPr(snapshot.community.pr, view as Filters)
  const rows = pr.map((row) => {
    // The render gate: GitCode has no check-run endpoint, so a repo gets a CI
    // reading only when one is configured (see the hint under the title).
    // The server already resolved the mode from `watch.ci` (platform checks,
    // a private CI command, or a platform that has no checks endpoint at all).
    const ciMode = row.ciMode ?? (row.platform === 'gitcode' ? 'no-endpoint' : 'platform')
    // A private CI that reads a real build carries its number, so the cell can
    // say 通过 #373 instead of a bare 通过 — and hovering shows the whole reading.
    const ciLabel = tr(ciKey(row.checksRollup, ciMode))
    const buildNo = row.ciDetail === undefined ? null : /#(\d+)/.exec(row.ciDetail)
    const ciCell = h('span', {
      title: row.ciDetail === undefined ? ciLabel : `${ciLabel}｜${row.ciDetail}`,
      style: { cursor: row.ciDetail === undefined ? 'default' : 'help' },
    }, buildNo === null ? ciLabel : `${ciLabel} #${buildNo[1]}`)
    const reviewerNames = row.reviewers ?? []
    const reviewers = reviewerNames.length === 0
      ? tr('pr.reviewerNone')
      : `${tr('pr.reviewersPending')} ${String(reviewerNames.length)} ${tr('pr.peopleUnit')}：${summarizeList(reviewerNames, 2)}`
    return [
      linkCell(h, `${platformLabel(row.platform)} #${String(row.number)}`, rowUrl(row.platform, row.repo, row.number, 'pull')),
      row.repo,
      row.title,
      tr(prStateKey(row.state, row.draft)),
      tr(stateKey(row.mergeability)),
      reviewers,
      String(row.commentCount ?? 0),
      ciCell,
      `${formatTime(row.updatedAt ?? row.lastSeenAt)}（${formatAgo(row.updatedAt ?? row.lastSeenAt)}）`,
    ]
  })
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('tab.communityPr')),
    txt(h, 'p', STYLES.hint, tr('pr.hint')),
    h('div', { style: STYLES.controls },
      filterOf(h, tr('filters.platform'), 'platform', ['all', 'github', 'gitcode'], view, tr, actions, (option) => `platform.${option}`),
      filterOf(h, tr('filters.repo'), 'prRepo', ['all', ...reposOf(snapshot.community.pr)], view, tr, actions, (option) => option),
      filterOf(h, tr('filters.state'), 'prState', ['all', 'open', 'merged', 'closed'], view, tr, actions, (option) => prStateKey(option, false))),
    txt(h, 'p', STYLES.hint, tr('pr.pieHint')),
    communityPiesOf(h, snapshot.community.pr, tr('pr.pieRepo'), tr('pr.pieState'), tr, (state) => prStateKey(state, false)),
    capMark(h, snapshot.community.pr.length, PAGE_CAPS.pr, tr),
    pr.length === 0
      ? txt(h, 'p', STYLES.muted, tr('empty.pr'))
      : tableOf(h, [tr('pr.repo'), tr('pr.repoName'), tr('pr.title'), tr('pr.state'), tr('pr.mergeability'), tr('pr.reviewers'), tr('pr.comments'), tr('pr.ci'), tr('pr.updatedAt')], rows, tr, [112, 210, 260, 82, 84, 168, 56, 96, 128]),
  )
}

/** Community · Issue: its own platform/state filter, opening on the open ones. */
function communityIssueOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const issue = filterIssue(snapshot.community.issue, view as Filters)
  const rows = issue.map((row) => [
    linkCell(h, `${platformLabel(row.platform)} ${repoLabel(row.repo, row.number)}`, rowUrl(row.platform, row.repo, row.number, 'issue')),
    row.title,
    tr(row.state === 'open' ? 'issue.stateOpen' : stateKey(row.state)),
    summarizeList(row.labels),
    summarizeList(row.assignees),
    String(row.comments),
    `${formatTime(row.updatedAt)}（${formatAgo(row.updatedAt)}）`,
  ])
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('tab.communityIssue')),
    txt(h, 'p', STYLES.hint, tr('issue.hint')),
    h('div', { style: STYLES.controls },
      filterOf(h, tr('filters.platform'), 'platform', ['all', 'github', 'gitcode'], view, tr, actions, (option) => `platform.${option}`),
      filterOf(h, tr('filters.state'), 'issueState', ['all', 'open', 'closed'], view, tr, actions, (option) => (option === 'open' ? 'issue.stateOpen' : stateKey(option)))),
    txt(h, 'p', STYLES.hint, tr('issue.pieHint')),
    communityPiesOf(h, snapshot.community.issue, tr('issue.pieRepo'), tr('issue.pieState'), tr, (state) => (state === 'open' ? 'issue.stateOpen' : `state.${state}`)),
    capMark(h, snapshot.community.issue.length, PAGE_CAPS.issue, tr),
    issue.length === 0
      ? txt(h, 'p', STYLES.muted, tr('empty.issue'))
      : tableOf(h, [tr('issue.repo'), tr('issue.title'), tr('issue.state'), tr('issue.labels'), tr('issue.assignees'), tr('issue.comments'), tr('issue.updatedAt')], rows, tr, [190, 330, 76, 180, 130, 60, 150]),
  )
}

/** The watch form: disabled, because 0.2.2-rc.1 registers no watch tool (D4). */
function watchOf(h: H, tr: Tr): unknown {
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('watch.title')),
    h('form', { style: STYLES.controls },
      h('input', { disabled: true, placeholder: tr('watch.toolAbsent'), 'aria-label': tr('watch.toolAbsent') }),
      h('button', { type: 'button', disabled: true }, tr('watch.title')),
      txt(h, 'span', STYLES.muted, tr('watch.toolAbsent'))))
}
/** Worker / session status -> the one colour the legend spells out. */
export function collabColor(status: string | null): string {
  if (status === 'running') return 'var(--dsw-alias-state-success-primary, #1e8e3e)'
  if (status === 'completed') return 'var(--dsw-alias-state-business-primary, #247bbf)'
  if (status === 'error' || status === 'failed') return 'var(--dsw-alias-state-error-primary, #c0392b)'
  return 'var(--dsw-alias-font-secondary, #5b6472)'
}

/** One lead card. State lives in the badge and the small square, not in a rail. */
function collabCardStyle(_status: string | null): Record<string, unknown> {
  return {
    border: '1px solid var(--dsw-alias-border-l3, #d8dbe0)',
    borderRadius: 8,
    padding: '6px 10px',
    marginBottom: 8,
  }
}

/** One worker chip: name + its state word + terminal time (that is the "why red"). */
function collabWorkerChip(h: H, worker: CollabRow['workers'][number], tr: Tr): unknown {
  const color = collabColor(worker.status)
  const tail = worker.terminalAt === null || worker.terminalAt === undefined ? '' : ` · ${tr('collab.endedAt')} ${formatTime(worker.terminalAt)}`
  return h('span', {
    className: `collab-worker collab-worker-${worker.status ?? 'other'}`,
    'data-task': worker.taskId ?? '',
    title: `${worker.taskId ?? ''} ${worker.model ?? ''}`.trim(),
    style: { border: `1px solid ${color}`, color, borderRadius: 6, padding: '1px 6px', fontSize: 11, whiteSpace: 'nowrap' },
  }, `${worker.name ?? worker.taskId ?? '?'} · ${tr(stateKey(worker.status ?? 'unknown'))}${tail}`)
}

/** Who opened the session: the probe's `inputSource`, spelled out in words. */
function collabOriginLabel(origin: string | null, tr: Tr): string {
  if (origin === 'interactive') return tr('collab.originInteractive')
  if (origin === 'task') return tr('collab.originTask')
  if (origin === null || origin === '') return tr('collab.unknown')
  return `${tr('collab.originOther')}（${origin}）`
}

/** One lead card: title, state/model, where+when, session id, then its workers. */
function collabLeadCard(h: H, lead: CollabRow, tr: Tr, unfinished = false): unknown {
  const children = lead.workers.length
  const running = lead.workers.filter((worker) => worker.status === 'running').length
  const completed = lead.workers.filter((worker) => worker.status === 'completed').length
  const failed = lead.workers.filter((worker) => worker.status === 'error' || worker.status === 'failed').length
  const tally = `${String(children)} ${tr('collab.workersUnit')}（${tr('state.running')} ${String(running)} / ${tr('state.completed')} ${String(completed)} / ${tr('state.error')} ${String(failed)}）`
  return h('div', {
    className: `collab-lead collab-lead-${lead.leadState}`,
    'data-lead': lead.leadId,
    'data-children': String(children),
    style: collabCardStyle(lead.leadState),
  },
  h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
    h('strong', { className: 'collab-lead-title', style: { fontSize: 13 } }, lead.leadTitle ?? lead.leadId),
    h('span', { style: { ...STYLES.badge, color: collabColor(lead.leadState) } }, tr(stateKey(lead.leadState))),
    unfinished ? h('span', { style: { ...STYLES.badge, color: '#247bbf', borderColor: '#247bbf' } }, tr('collab.unfinished')) : null,
    lead.leadModel === null ? null : h('span', { style: STYLES.badge }, lead.leadModel),
  ),
  txt(h, 'div', STYLES.muted, `${tr('collab.dir')} ${lead.leadCwd ?? '—'} · ${tr('collab.started')} ${formatTime(lead.leadStartedAt)} · ${tr('collab.recent')} ${formatTime(lead.leadLastActivityAt)} · ${tr('collab.session')} ${lead.leadId}`),
  txt(h, 'div', { className: 'collab-lead-origin', style: { ...STYLES.muted, marginTop: 2 } }, `${tr('collab.origin')} ${collabOriginLabel(lead.leadOrigin, tr)} · ${tr('collab.prompt')} ${lead.leadFirstPrompt ?? '—'}`),
  children === 0
    ? txt(h, 'div', STYLES.muted, `${tr('collab.childless')}（${tr('collab.noEdge')}）`)
    : h('div', { className: 'collab-branch', style: { marginTop: 4 } },
      txt(h, 'div', STYLES.muted, `${tally} · ${tr('collab.tree')}`),
      // Top-down tree, one child per row: the trunk is this left rail and each
      // child hangs off it with an elbow, so lines never cross no matter how
      // many child tasks a session owns.
      h('div', {
        className: 'collab-children',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          marginLeft: 6,
          paddingLeft: 12,
          borderLeft: '1px solid var(--dsw-alias-border-l3, #d8dbe0)',
        },
      },
      ...lead.workers.map((worker, index) => h('div', {
        className: 'collab-worker-row',
        style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 },
      },
      h('span', { className: 'collab-elbow', style: { color: 'var(--dsw-alias-border-l3, #d8dbe0)', fontSize: 12, lineHeight: 1 } }, index === children - 1 ? '└' : '├'),
      collabWorkerChip(h, worker, tr)))),
    ),
  )
}

/** The colour legend: four dots, each with the sentence that explains it. */
function collabLegendOf(h: H, tr: Tr): unknown {
  const item = (status: string | null, key: string): unknown => h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-start' } },
    h('span', { style: { width: 10, height: 10, marginTop: 4, borderRadius: 2, border: `2px solid ${collabColor(status)}`, display: 'inline-block', flexShrink: 0 } }),
    txt(h, 'span', STYLES.muted, tr(key)))
  return h('div', { className: 'collab-legend', style: { display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10, maxWidth: 980 } },
    item('running', 'collab.color.running'),
    item('completed', 'collab.color.completed'),
    item('error', 'collab.color.error'),
    item(null, 'collab.color.idle'))
}

/**
 * The collaboration board: **one mechanical row per machine**, stacked top to
 * bottom (three machines no longer squeeze into one line; ten would still read).
 * Inside a machine row every lead is a card with its workers as chips, so the
 * colour, the child tasks and the failure终点 are all spelled out in text.
 */
export function collabGraphOf(
  h: H,
  rows: readonly CollabRow[],
  tr: Tr,
  machineOrder?: readonly string[],
  allRows?: readonly CollabRow[],
  forced?: ReadonlySet<string>,
): unknown {
  const lanes = new Map<string, CollabRow[]>()
  // Every session of the host, drawn or not: the machine header counts the open
  // ones separately from the running ones.
  const openedByMachine = new Map<string, CollabRow[]>()
  for (const row of allRows ?? rows) {
    const list = openedByMachine.get(row.machine) ?? []
    list.push(row)
    openedByMachine.set(row.machine, list)
  }
  // Leads that actually have workers first (most children first), then the
  // freshest activity: a machine row reads as "what is running" at the top.
  const ordered = [...rows].sort((left, right) =>
    right.workers.length - left.workers.length
    || String(right.leadLastActivityAt ?? '').localeCompare(String(left.leadLastActivityAt ?? '')))
  for (const row of ordered) {
    const lane = lanes.get(row.machine) ?? []
    lane.push(row)
    lanes.set(row.machine, lane)
  }
  if (lanes.size === 0) return txt(h, 'p', STYLES.muted, tr('empty.collab'))
  // Stable machine order: the profile's own source order first (gmk, thunder,
  // macmini), anything unknown after it alphabetically — a lane must not move
  // just because another machine got busier.
  const order = machineOrder ?? []
  const rank = (machine: string): number => {
    const index = order.indexOf(machine)
    return index === -1 ? order.length : index
  }
  const lanePairs = ([...lanes] as Array<[string, CollabRow[]]>).sort((left, right) => rank(left[0]) - rank(right[0]) || left[0].localeCompare(right[0]))
  return h('div', { className: 'collab-board', style: { display: 'flex', flexDirection: 'column', gap: 14 } },
    ...lanePairs.map(([machine, leads]) => h('section', {
      className: 'collab-lane',
      'data-machine': machine,
      style: { border: '1px solid var(--dsw-alias-border-l3, #d8dbe0)', borderRadius: 10, padding: '8px 10px' },
    },
    h('div', { style: { display: 'flex', gap: 10, alignItems: 'baseline', marginBottom: 8, flexWrap: 'wrap' } },
      h('strong', { className: 'collab-machine', style: { fontSize: 14 } }, `${tr('collab.machine')} ${machine}`),
      // Two numbers on purpose: how many are working this minute, and how many
      // sessions are still open on the host. Four open terminals with one agent
      // running used to read as "1 个活跃会话", which is what made the numbers
      // look wrong.
      txt(h, 'span', STYLES.muted, `${String(leads.length)} ${tr('collab.leadsUnit')} · ${tr('collab.openRecent')} ${String(recentOpenOf(openedByMachine.get(machine) ?? []))} · ${String(leads.reduce((sum, lead) => sum + lead.workers.length, 0))} ${tr('collab.workersUnit')}`)),
    ...leads.map((lead) => collabLeadCard(h, lead, tr, forced !== undefined && forced.has(`${machine.toLowerCase()}\u0000${lead.leadId}`))))
  ))
}


/**
 * The same sessions as a table: one row per session, every field the card shows
 * plus the worker tally, so "this box is which session, started when, from which
 * directory" has a copyable answer (the graph is for shape, the table for facts).
 */
function collabDetailOf(h: H, rows: readonly CollabRow[], tr: Tr): unknown {
  const tableRows = rows.map((lead) => [
    lead.machine,
    lead.leadTitle ?? '—',
    lead.leadId,
    tr(stateKey(lead.leadState)),
    lead.leadModel ?? '—',
    lead.leadCwd ?? '—',
    collabOriginLabel(lead.leadOrigin, tr),
    lead.leadFirstPrompt === null ? '—' : `${lead.leadFirstPrompt.slice(0, 56)}${lead.leadFirstPrompt.length > 56 ? '…' : ''}`,
    formatTime(lead.leadStartedAt),
    formatTime(lead.leadLastActivityAt),
  ])
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('collab.detailTitle')),
    txt(h, 'p', STYLES.hint, tr('collab.detailHint')),
    tableOf(h, [
      tr('collab.machine'), tr('collab.title2'), tr('collab.session'), tr('collab.state2'), tr('collab.model2'),
      tr('collab.dir2'), tr('collab.origin'), tr('collab.prompt2'), tr('collab.started'), tr('collab.recent'),
    ], tableRows, tr, [70, 108, 150, 58, 118, 128, 88, 178, 88, 78]),
  )
}

/**
 * 巡检作战指挥仓: what is up right now (source health), what is running
 * (collab graph) and what is owed (the error ledger). The job table moved to
 * its own board so this page stays a "now" view.
 */
function inspectOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const unfinished = unfinishedMachinesOf(snapshot)
  const forced = forcedMainControls(snapshot, unfinished)
  const collabScope = collabScoped(snapshot.collab ?? [], view.collabScope, forced)
  const healthRows = snapshot.fleet.health.map((row) => [
    hostLabel(row.sourceId),
    tr(stateKey(row.state)),
    row.latencyMs === null ? '—' : `${String(row.latencyMs)} ms`,
    formatTime(row.checkedAt),
    String(row.consecutiveFailures),
    row.message === null ? '—' : row.message,
  ])
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('health.title')),
    txt(h, 'p', STYLES.hint, tr('health.legend')),
    capMark(h, snapshot.fleet.health.length, PAGE_CAPS.health, tr),
    snapshot.fleet.health.length === 0 ? txt(h, 'p', STYLES.muted, tr('empty.health')) : tableOf(h, [tr('health.source'), tr('health.state'), tr('health.latency'), tr('health.checkedAt'), tr('health.failures'), tr('health.message')], healthRows, tr, [90, 70, 96, 140, 78, 500]),
    h('h3', { style: STYLES.sectionTitle }, tr('collab.title')),
    txt(h, 'p', STYLES.hint, tr('collab.legend')),
    collabLegendOf(h, tr),
    h('div', { style: STYLES.controls },
      ...(['active', 'all'] as const).map((scope) => h('button', {
        type: 'button',
        style: view.collabScope === scope ? STYLES.activeTab : STYLES.tab,
        'aria-pressed': view.collabScope === scope,
        onClick: () => actions.setFilter('collabScope', scope),
      }, tr(`collab.scope.${scope}`))),
      txt(h, 'span', STYLES.muted, `${tr('collab.activeNow')}: ${String(collabScoped(snapshot.collab ?? [], 'active', forced).rows.length)} · ${tr('collab.openRecent')}: ${String(recentOpenOf(snapshot.collab ?? []))} · ${tr('collab.idleHidden')}: ${String(collabScope.hidden)} · ${tr('collab.dupMerged')}: ${String(collabScope.merged)}`)),
    collabScope.rows.length === 0
      ? txt(h, 'p', STYLES.muted, tr('empty.collabActive'))
      : collabGraphOf(h, collabScope.rows, tr, snapshot.fleet.health.map((row) => hostLabel(row.sourceId).replace(/（.*）$/, '')), snapshot.collab ?? [], forced),
    capMark(h, (snapshot.collab ?? []).length, PAGE_CAPS.collabLeads, tr),
    // The detail table keeps the idle sessions too (进行中 first): "which
    // session is this, who started it" must stay answerable for the sessions
    // the board itself hides — that is exactly the /tmp question.
    collabDetailOf(h, [...collabScoped(snapshot.collab ?? [], 'all', forced).rows]
      .sort((left, right) => Number(collabIsActive(right, unfinished)) - Number(collabIsActive(left, unfinished))
        || String(right.leadLastActivityAt ?? '').localeCompare(String(left.leadLastActivityAt ?? '')))
      .slice(0, 60), tr),
    h('h3', { style: STYLES.sectionTitle }, tr('ledger.record')),
    capMark(h, snapshot.ledger.length, PAGE_CAPS.ledger, tr),
    snapshot.ledger.length === 0 ? txt(h, 'p', STYLES.muted, tr('empty.ledger')) : ledgerList(h, snapshot, tr, actions, STYLES),
    view.level === 'all' ? null : txt(h, 'p', STYLES.muted, tr('filters.level')),
  )
}

/** A 10-dot tally: one dot per recent run, plus the success/failure count. */
function recentRunsCell(h: H, recent: JobRow['recentRuns'], tr: Tr): unknown {
  const runs = recent ?? []
  if (runs.length === 0) return txt(h, 'span', STYLES.muted, tr('jobs.noHistory'))
  const ok = runs.filter((run) => run.status === 'ok').length
  const bad = runs.filter((run) => run.status === 'failed' || run.status === 'timeout').length
  const dots = runs.map((run) => {
    const tone = run.status === 'ok' ? '#1e8e3e' : run.status === 'running' ? '#a15c00' : '#c0392b'
    return h('span', { title: `${formatTime(run.at)} · ${tr(stateKey(run.status))}`, style: { color: tone, fontSize: 13, lineHeight: 1 } }, '●')
  })
  return h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
    ...dots,
    txt(h, 'span', STYLES.muted, `${String(ok)} ${tr('jobs.okUnit')} / ${String(bad)} ${tr('jobs.badUnit')}`))
}

/** 巡检任务详情: host, what the job does, when it runs, and how the last 10 went. */
function jobsOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const jobs = filterJob(snapshot.fleet.jobs, { source: view.jobSource, status: view.jobStatus, query: view.jobQuery })
  const rows = jobs.map((row) => [
    hostLabel(row.sourceId),
    h('div', null,
      h('strong', null, row.name),
      txt(h, 'div', STYLES.muted, row.description === null || row.description === undefined ? tr('jobs.noDescription') : row.description)),
    scheduleText(row.schedule) ?? tr('jobs.noSchedule'),
    row.lastStatus === null ? tr('jobs.notRun') : tr(stateKey(row.lastStatus)),
    recentRunsCell(h, row.recentRuns, tr),
    row.greenStreak === 0 ? tr('jobs.streakNone') : `${String(row.greenStreak)} ${tr('jobs.streakUnit')}`,
    formatTime(row.lastRunAt),
  ])
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('tab.jobs')),
    txt(h, 'p', STYLES.hint, tr('jobs.hint')),
    h('div', { style: STYLES.controls },
      filterOf(h, tr('filters.source'), 'jobSource', ['all', ...sourcesOf(snapshot.fleet.jobs)], view, tr, actions),
      filterOf(h, tr('filters.state'), 'jobStatus', ['all', 'ok', 'failed', 'timeout'], view, tr, actions),
      searchOf(h, tr('filters.search'), view, tr, actions)),
    txt(h, 'p', STYLES.muted, `${tr('jobs.matched')}: ${String(jobs.length)} / ${String(snapshot.fleet.jobs.length)}`),
    capMark(h, snapshot.fleet.jobs.length, PAGE_CAPS.jobs, tr),
    snapshot.fleet.jobs.length === 0
      ? txt(h, 'p', STYLES.muted, tr('empty.jobs'))
      : jobs.length === 0
        ? txt(h, 'p', STYLES.muted, tr('empty.jobsFiltered'))
        : tableOf(h, [tr('jobs.host'), tr('jobs.name'), tr('jobs.schedule'), tr('jobs.lastStatus'), tr('jobs.recent'), tr('jobs.streak'), tr('jobs.lastRunAt')], rows, tr, [92, 320, 160, 76, 200, 118, 130]),
  )
}

/** The ledger list: one button per row, unresolved first (the snapshot already sorted). */
function ledgerList(h: H, snapshot: UiSnapshot, tr: Tr, actions: Actions, styles: typeof STYLES): unknown {
  const items = snapshot.ledger.map((row) => h('li', { key: row.recordId },
    h('button', { type: 'button', style: styles.rowButton, onClick: () => actions.openRecord(row.recordId) },
      `● ${row.recordId}`,
      txt(h, 'span', { ...styles.muted, ...toneStyle(badgeTone(row.state)) }, ` ${tr(stateKey(row.state))} · ${String(row.count)}× · ${formatTime(row.lastSeen)}`))))
  return h('ul', { style: { listStyle: 'none', padding: 0, margin: 0 } }, ...items)
}

/** The resolve form: three actions, a note field, and the copy outcome. */
function resolveOf(h: H, view: ViewState, tr: Tr, actions: Actions): unknown {
  return h('section', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('form.title')),
    h('textarea', { value: view.note, maxLength: 200, 'aria-label': tr('form.note'), placeholder: tr('form.note'), onChange: (event: { target: { value: string } }) => actions.setFilter('note', event.target.value) }),
    h('div', { style: STYLES.controls },
      ...['fix-applied', 'wontfix', 'reopen'].map((action) => h('button', { type: 'button', onClick: () => actions.copyResolve(action) }, tr(`form.action.${action}`))),
      txt(h, 'span', STYLES.muted, tr('form.hint'))),
    view.copied === 'ok' ? txt(h, 'span', STYLES.muted, tr('form.copied')) : null,
    view.copied === 'fail' ? txt(h, 'span', STYLES.warn, tr('form.copyFailed')) : null,
  )
}

/** Detail drawer: six ledger fields, the record timeline, and the resolve form. */
function drawerOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const record = recordOf(snapshot, view.recordId)
  const timeline = timelineOf(snapshot, view.recordId ?? '')
  const field = (key: string, value: string): unknown => h('div', { style: STYLES.field }, txt(h, 'span', STYLES.fieldKey, key), txt(h, 'span', null, value))
  return h('div', { style: STYLES.drawer },
    h('aside', { style: STYLES.panel, role: 'dialog', 'aria-modal': true, 'aria-label': tr('drawer.title') },
      h('h3', { style: STYLES.sectionTitle }, tr('drawer.title')),
      h('button', { type: 'button', onClick: () => actions.closeRecord() }, tr('close')),
      record === null ? txt(h, 'p', STYLES.muted, tr('empty.ledger')) : h('div', null,
        field(tr('drawer.record'), record.recordId),
        field(tr('drawer.state'), tr(stateKey(record.state))),
        field(tr('drawer.severity'), record.severity),
        field(tr('drawer.count'), String(record.count)),
        field(tr('drawer.lastSeen'), formatTime(record.lastSeen)),
        field(tr('drawer.analysis'), tr(analysisKey(record.analysisState)))),
      h('h4', { style: STYLES.sectionTitle }, tr('drawer.timeline')),
      timeline.length === 0 ? txt(h, 'p', STYLES.muted, tr('drawer.noTimeline')) : h('div', { style: STYLES.timeline },
        ...timeline.map((event) => h('div', { key: `${event.at}-${String(event.index)}` }, `${formatTime(event.at)} · ${event.kind} · ${event.summary}`))),
      resolveOf(h, view, tr, actions),
    ))
}

/**
 * Build the whole page tree.
 * @param h - `React.createElement`.
 * @param input - snapshot, load status and view state.
 * @param tr - dictionary lookup.
 * @param actions - control callbacks.
 */
/**
 * Machines whose 主控台账 has not walked the discipline to the end.
 *
 * The owner's rule: unfinished means running. A batch counts as finished only
 * when the PR stage itself is done; anything else — stalled, blocked, dead — is
 * still 运行中, so its machine's 主控 session must not be filed away as idle.
 */
function unfinishedMachinesOf(snapshot: UiSnapshot): Set<string> {
  const set = new Set<string>()
  for (const batch of snapshot.campaign ?? []) {
    const pr = batch.stages.find((stage) => stage.id === 'pr')
    if (pr !== undefined && pr.status === 'done') continue
    set.add(batch.machine.toLowerCase())
  }
  return set
}

/**
 * The 主控 session the machine's unfinished batch belongs to: the freshest
 * 主控 session on that machine, and only that one.
 *
 * Promoting every 主控 session on the machine would file months of archives as
 * running; the newest one is the run the open ledger describes.
 */
function forcedMainControls(snapshot: UiSnapshot, unfinished: ReadonlySet<string>): Set<string> {
  const best = new Map<string, CollabRow>()
  for (const row of snapshot.collab ?? []) {
    const machine = row.machine.toLowerCase()
    if (!unfinished.has(machine) || !collabIsMainControl(row)) continue
    const seen = best.get(machine)
    if (seen === undefined || String(row.leadLastActivityAt ?? '') > String(seen.leadLastActivityAt ?? '')) best.set(machine, row)
  }
  return new Set([...best.entries()].map(([machine, row]) => `${machine}\u0000${row.leadId}`))
}

/**
 * How many sessions are still "open": written to inside the window, whether or
 * not the agent is working right now. The 45-minute rule above answers "who is
 * running this minute"; a session that finished half an hour ago and sits in a
 * terminal is still open, and counting only the first made a host with four open
 * sessions read as one.
 */
const OPEN_WINDOW_MS = 4 * 60 * 60 * 1000

/** Count the sessions written to inside `OPEN_WINDOW_MS`. */
function recentOpenOf(rows: readonly CollabRow[]): number {
  const now = Date.now()
  const seen = new Set<string>()
  let count = 0
  for (const row of rows) {
    const at = row.leadLastActivityAt === null || row.leadLastActivityAt === undefined ? Number.NaN : Date.parse(row.leadLastActivityAt)
    if (Number.isNaN(at) || now - at > OPEN_WINDOW_MS || now - at < -OPEN_WINDOW_MS) continue
    const key = row.leadId === '' ? `cwd:${row.leadCwd}` : row.leadId
    if (seen.has(key)) continue
    seen.add(key)
    count += 1
  }
  return count
}

export function buildPage(h: H, input: PageInput, tr: Tr, actions: Actions): unknown {
  const { snapshot, view } = input
  const body = snapshot === null
    ? txt(h, 'p', STYLES.muted, tr('loading'))
    : view.tab === 'campaign'
      ? campaignOf(h, snapshot, tr)
      : view.tab === 'community-pr'
      ? communityPrOf(h, snapshot, view, tr, actions)
      : view.tab === 'community-issue'
        ? communityIssueOf(h, snapshot, view, tr, actions)
        : view.tab === 'jobs'
          ? jobsOf(h, snapshot, view, tr, actions)
          : inspectOf(h, snapshot, view, tr, actions)
  return h('section', { style: STYLES.root, 'aria-label': tr('title') },
    headerOf(h, input, tr),
    bannerOf(h, input, tr),
    tabsOf(h, view, tr, actions),
    body,
    view.recordId === null ? null : drawerOf(h, snapshot as UiSnapshot, view, tr, actions),
    snapshot === null ? watchOf(h, tr) : null,
  )
}

/** The runtime deps `createPage` needs (React table, fetch, dictionary lookup). */
export interface PageDeps {
  React: {
    createElement: H
    useState<T>(value: T): [T, (next: T | ((current: T) => T)) => void]
    useEffect(run: () => () => void, deps?: readonly unknown[]): void
  }
  fetchSnapshot(): Promise<UiSnapshot>
  translate: Tr
}

/**
 * The page component: 30s refresh loop in `useEffect`, view state in `useState`,
 * and no timer in `apply` (the slot owns the component lifetime).
 */
export function createPage(deps: PageDeps): () => unknown {
  const { React, fetchSnapshot, translate } = deps
  const h = React.createElement
  return function WorkbenchPage(): unknown {
    const [snapshot, setSnapshot] = React.useState<UiSnapshot | null>(null)
    const [status, setStatus] = React.useState<'loading' | 'ok' | 'error'>('loading')
    const [message, setMessage] = React.useState<string | null>(null)
    const [view, setView] = React.useState<ViewState>(initialView())
    React.useEffect(() => {
      let cancelled = false
      const refresh = () => {
        fetchSnapshot().then((body) => {
          if (cancelled) return
          setSnapshot(body)
          setStatus('ok')
          setMessage(null)
        }, (error: unknown) => {
          if (cancelled) return
          setStatus('error')
          setMessage(String(error))
        })
      }
      refresh()
      // 15s, and the effect must run **once**: without the empty dep list React
      // re-runs it after every render, so each fetched snapshot started another
      // timer and the board both hammered the route and stalled behind it.
      const timer = setInterval(refresh, 15_000)
      // A tab that was hidden for a while must not show the snapshot it left
      // behind: refresh the moment it becomes visible again.
      const doc = (globalThis as {
        document?: {
          visibilityState?: string
          addEventListener?: (type: string, run: () => void) => void
          removeEventListener?: (type: string, run: () => void) => void
        }
      }).document
      const onVisible = (): void => {
        if (doc?.visibilityState === 'visible') refresh()
      }
      doc?.addEventListener?.('visibilitychange', onVisible)
      return () => {
        cancelled = true
        clearInterval(timer)
        doc?.removeEventListener?.('visibilitychange', onVisible)
      }
    }, [])
    const actions: Actions = {
      selectTab: (tab) => setView((value) => ({ ...value, tab })),
      setFilter: (field, value) => setView((current) => ({ ...current, [field]: value })),
      openRecord: (recordId) => setView((current) => ({ ...current, recordId, copied: null })),
      closeRecord: () => setView((current) => ({ ...current, recordId: null, copied: null })),
      copyResolve: (action) => {
        const text = resolveCallText(view.recordId ?? '', action, view.note)
        const settle = (ok: boolean) => setView((current) => ({ ...current, copied: ok ? 'ok' : 'fail' }))
        const clipboard = (globalThis as { navigator?: { clipboard?: { writeText(input: string): Promise<void> } } }).navigator?.clipboard
        if (clipboard === undefined) {
          settle(false)
          return
        }
        clipboard.writeText(text).then(() => settle(true), () => settle(false))
      },
    }
    return buildPage(h, { snapshot, status, message, view }, translate, actions)
  }
}

/** Event-limit re-export so the page can name the same ceiling in tests. */
export const EVENT_LIMIT = PAGE_EVENT_LIMIT
