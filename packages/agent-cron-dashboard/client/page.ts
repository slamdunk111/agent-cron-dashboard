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
  cwdTail,
  filterEvents,
  filterIssue,
  filterJob,
  filterPr,
  lastEventOf,
  recordOf,
  resolveCallText,
  segmentTruncated,
  sourcesOf,
  timelineOf,
  type CollabRow,
  type Filters,
  type UiSnapshot,
} from '../src/ui/data.ts'
import { analysisKey, badgeTone, formatTime, platformLabel, repoLabel, stateKey, streakLabel, summarizeList } from '../src/ui/formats.ts'

/** The dictionary lookup the page uses (missing key falls back to English, then the key). */
export type Tr = (key: string) => string
/** `React.createElement` by another name. */
type H = (tag: string, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown
/** The four boards: PR list, issue list, the inspect room and the job detail. */
export type Tab = 'community-pr' | 'community-issue' | 'fleet' | 'jobs'
/** The client-side view state the user drives. */
export interface ViewState {
  tab: Tab
  platform: string
  prState: string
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
  setFilter(field: 'platform' | 'prState' | 'issueState' | 'level' | 'note' | 'jobSource' | 'jobStatus' | 'jobQuery' | 'collabScope', value: string): void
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
    txt(h, 'span', STYLES.muted, `${tr('refreshed')}: ${snapshot === null ? '—' : formatTime(snapshot.at)}`),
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
function filterOf(h: H, label: string, field: 'platform' | 'prState' | 'issueState' | 'level' | 'jobSource' | 'jobStatus', options: readonly string[], view: ViewState, tr: Tr, actions: Actions): unknown {
  const value = view[field]
  return h('label', { style: STYLES.muted }, `${label}:`,
    h('select', { value, onChange: (event: { target: { value: string } }) => actions.setFilter(field, event.target.value) },
      ...options.map((option) => h('option', { value: option }, option === 'all' ? tr('filters.all') : tr(`state.${option}`)))))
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

/** Community · PR: only this board's own state filter, defaulting to 待修. */
function communityPrOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const pr = filterPr(snapshot.community.pr, view as Filters)
  const rows = pr.map((row) => {
    const last = lastEventOf(snapshot, row.key)
    // GitCode exposes neither reviews nor check-runs (measured on api/v5): the
    // cell says so instead of pretending the answer is an empty value.
    const absent = row.platform === 'gitcode'
    return [
      `${platformLabel(row.platform)} ${repoLabel(row.repo, row.number)}`,
      row.title,
      tr(stateKey(row.state)),
      row.draft ? tr('pr.draftYes') : tr('pr.draftNo'),
      tr(stateKey(row.mergeability)),
      absent ? tr('pr.platformAbsent') : row.reviewDecision === 'none' ? tr('pr.reviewNone') : tr(stateKey(row.reviewDecision)),
      absent ? tr('pr.platformAbsent') : row.checksRollup === 'none' ? tr('pr.ciNone') : tr(stateKey(row.checksRollup)),
      last === null ? '—' : formatTime(last.at),
    ]
  })
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('tab.communityPr')),
    txt(h, 'p', STYLES.hint, tr('pr.hint')),
    h('div', { style: STYLES.controls },
      filterOf(h, tr('filters.platform'), 'platform', ['all', 'github', 'gitcode'], view, tr, actions),
      filterOf(h, tr('filters.state'), 'prState', ['all', 'open', 'merged', 'closed'], view, tr, actions)),
    capMark(h, snapshot.community.pr.length, PAGE_CAPS.pr, tr),
    pr.length === 0
      ? txt(h, 'p', STYLES.muted, tr('empty.pr'))
      : tableOf(h, [tr('pr.repo'), tr('pr.title'), tr('pr.state'), tr('pr.draft'), tr('pr.mergeability'), tr('pr.reviewDecision'), tr('pr.ci'), tr('pr.lastEvent')], rows, tr, [200, 340, 70, 60, 90, 110, 80, 110]),
  )
}

/** Community · Issue: its own platform/state filter, defaulting to 待修. */
function communityIssueOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const issue = filterIssue(snapshot.community.issue, view as Filters)
  const rows = issue.map((row) => {
    const last = lastEventOf(snapshot, row.key)
    return [
      `${platformLabel(row.platform)} ${repoLabel(row.repo, row.number)}`,
      row.title,
      tr(stateKey(row.state)),
      summarizeList(row.labels),
      summarizeList(row.assignees),
      String(row.comments),
      row.lastCommentBy === null ? tr('issue.noCommenter') : `${row.lastCommentBy} ${formatTime(row.lastCommentAt)}`,
      last === null ? '—' : formatTime(last.at),
    ]
  })
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('tab.communityIssue')),
    txt(h, 'p', STYLES.hint, tr('issue.hint')),
    h('div', { style: STYLES.controls },
      filterOf(h, tr('filters.platform'), 'platform', ['all', 'github', 'gitcode'], view, tr, actions),
      filterOf(h, tr('filters.state'), 'issueState', ['all', 'open', 'closed'], view, tr, actions)),
    capMark(h, snapshot.community.issue.length, PAGE_CAPS.issue, tr),
    issue.length === 0
      ? txt(h, 'p', STYLES.muted, tr('empty.issue'))
      : tableOf(h, [tr('issue.repo'), tr('issue.title'), tr('issue.state'), tr('issue.labels'), tr('issue.assignees'), tr('issue.comments'), tr('issue.lastComment'), tr('issue.lastEvent')], rows, tr, [200, 320, 70, 190, 130, 70, 190, 110]),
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

/** Worker status -> edge/box colour (the four buckets plus gray). */
export function collabColor(status: string | null): string {
  if (status === 'running') return 'var(--dsw-alias-state-success-primary, #1e8e3e)'
  if (status === 'completed') return 'var(--dsw-alias-state-business-primary, #247bbf)'
  if (status === 'error' || status === 'failed') return 'var(--dsw-alias-state-error-primary, #c0392b)'
  return 'var(--dsw-alias-font-secondary, #5b6472)'
}

/** Layout constants of the collab SVG (one lane per machine, lead column + worker column). */
const COLLAB = { laneWidth: 620, leadWidth: 260, leadHeight: 70, workerWidth: 200, workerHeight: 26, gapY: 6, padX: 12, padTop: 30, padBottom: 12 } as const

/**
 * The collab graph: one SVG lane per machine; lead nodes left, worker nodes
 * right, a bezier edge per lead->worker pair, edge/box coloured by status.
 * Pure SVG (no chart dependency); every node/edge carries a class a test can
 * assert on (`collab-lane`, `collab-lead`, `collab-worker`, `collab-edge`).
 */
export function collabGraphOf(h: H, rows: readonly CollabRow[], tr: Tr): unknown {
  const lanes = new Map<string, CollabRow[]>()
  // Leads that actually have workers first (most children first), then the
  // freshest activity: the unconnected majority sinks to the bottom instead of
  // burying the few edges the graph exists for.
  const ordered = [...rows].sort((left, right) =>
    right.workers.length - left.workers.length
    || String(right.leadLastActivityAt ?? '').localeCompare(String(left.leadLastActivityAt ?? '')))
  for (const row of ordered) {
    const lane = lanes.get(row.machine) ?? []
    lane.push(row)
    lanes.set(row.machine, lane)
  }
  if (lanes.size === 0) return txt(h, 'p', STYLES.muted, tr('empty.collab'))
  const laneNodes: unknown[] = []
  let offsetX = 0
  let maxBottom = 0
  for (const [machine, leads] of lanes) {
    let y = COLLAB.padTop
    const nodes: unknown[] = []
    const edges: unknown[] = []
    const leadX = COLLAB.padX
    const workerX = COLLAB.padX + COLLAB.leadWidth + 60
    for (const lead of leads) {
      const color = collabColor(lead.leadState)
      const leadTop = y
      const children = lead.workers.length
      // Line 2 = what the box is (session state · the model the session itself
      // recorded · how many child tasks), line 3 = where it runs and when it last
      // moved, so an old October session can never read as "now".
      const detail = `${tr(stateKey(lead.leadState))}${lead.leadModel === null ? '' : ` · ${lead.leadModel}`}`
      const work = `${children === 0 ? tr('collab.childless') : `${String(children)} ${tr('collab.children')}`} · ${tr('collab.recent')} ${formatTime(lead.leadLastActivityAt)}`
      const where = `${tr('collab.dir')} ${cwdTail(lead.leadCwd) || '—'}`
      nodes.push(h('g', { className: 'collab-lead', 'data-lead': lead.leadId, 'data-children': String(children) },
        h('rect', { x: leadX, y: leadTop, width: COLLAB.leadWidth, height: COLLAB.leadHeight, rx: 8, fill: 'none', stroke: color, strokeWidth: 1.5 }),
        h('text', { x: leadX + 8, y: leadTop + 16, fontSize: 11, fill: 'currentColor' }, (lead.leadTitle ?? lead.leadId).slice(0, 32)),
        h('text', { x: leadX + 8, y: leadTop + 32, fontSize: 10, fill: 'var(--dsw-alias-font-secondary, #5b6472)' }, detail.slice(0, 46)),
        h('text', { x: leadX + 8, y: leadTop + 46, fontSize: 10, fill: 'var(--dsw-alias-font-secondary, #5b6472)' }, work.slice(0, 46)),
        h('text', { x: leadX + 8, y: leadTop + 60, fontSize: 10, fill: 'var(--dsw-alias-font-secondary, #5b6472)' }, where.slice(0, 46)),
      ))
      let workerTop = leadTop + COLLAB.leadHeight + COLLAB.gapY
      for (const worker of lead.workers) {
        const workerColor = collabColor(worker.status)
        const cx1 = leadX + COLLAB.leadWidth
        const cx2 = workerX
        const cy = workerTop + COLLAB.workerHeight / 2
        edges.push(h('path', { className: `collab-edge collab-edge-${worker.status ?? 'other'}`, d: `M ${cx1} ${leadTop + COLLAB.leadHeight / 2} C ${cx1 + 30} ${leadTop + COLLAB.leadHeight / 2}, ${cx2 - 30} ${cy}, ${cx2} ${cy}`, fill: 'none', stroke: workerColor, strokeWidth: 1.5 }))
        nodes.push(h('g', { className: `collab-worker collab-worker-${worker.status ?? 'other'}`, 'data-task': worker.taskId ?? '' },
          h('rect', { x: workerX, y: workerTop, width: COLLAB.workerWidth, height: COLLAB.workerHeight, rx: 6, fill: 'none', stroke: workerColor, strokeWidth: 1 }),
          h('text', { x: workerX + 6, y: workerTop + 17, fontSize: 10, fill: 'currentColor' }, (worker.name ?? worker.taskId ?? '?').slice(0, 28)),
        ))
        workerTop += COLLAB.workerHeight + COLLAB.gapY
      }
      y = Math.max(workerTop, leadTop + COLLAB.leadHeight) + 14
    }
    const laneHeight = y - 14 + COLLAB.padBottom
    maxBottom = Math.max(maxBottom, laneHeight)
    laneNodes.push(h('g', { className: 'collab-lane', 'data-machine': machine, transform: `translate(${offsetX}, 0)` },
      h('text', { x: COLLAB.padX, y: 16, fontSize: 12, fontWeight: 600, fill: 'currentColor' }, machine),
      ...edges,
      ...nodes,
    ))
    offsetX += COLLAB.laneWidth
  }
  return h('svg', { className: 'collab-graph', width: offsetX, height: maxBottom, viewBox: `0 0 ${String(offsetX)} ${String(maxBottom)}`, role: 'img', 'aria-label': tr('collab.title'), style: { maxWidth: '100%', height: 'auto' } }, ...laneNodes)
}

/**
 * 巡检作战指挥仓: what is up right now (source health), what is running
 * (collab graph) and what is owed (the error ledger). The job table moved to
 * its own board so this page stays a "now" view.
 */
function inspectOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const collabScope = collabScoped(snapshot.collab ?? [], view.collabScope)
  const healthRows = snapshot.fleet.health.map((row) => [
    row.sourceId, tr(stateKey(row.state)), row.latencyMs === null ? '—' : `${String(row.latencyMs)} ms`, formatTime(row.checkedAt), String(row.consecutiveFailures),
  ])
  return h('div', { style: STYLES.section },
    h('h3', { style: STYLES.sectionTitle }, tr('health.title')),
    txt(h, 'p', STYLES.hint, tr('health.legend')),
    capMark(h, snapshot.fleet.health.length, PAGE_CAPS.health, tr),
    snapshot.fleet.health.length === 0 ? txt(h, 'p', STYLES.muted, tr('empty.health')) : tableOf(h, [tr('health.source'), tr('health.state'), tr('health.latency'), tr('health.checkedAt'), tr('health.failures')], healthRows, tr, [210, 80, 100, 140, 90]),
    h('h3', { style: STYLES.sectionTitle }, tr('collab.title')),
    txt(h, 'p', STYLES.hint, tr('collab.legend')),
    h('div', { style: STYLES.controls },
      ...(['active', 'all'] as const).map((scope) => h('button', {
        type: 'button',
        style: view.collabScope === scope ? STYLES.activeTab : STYLES.tab,
        'aria-pressed': view.collabScope === scope,
        onClick: () => actions.setFilter('collabScope', scope),
      }, tr(`collab.scope.${scope}`))),
      txt(h, 'span', STYLES.muted, `${tr('collab.activeNow')}: ${String(collabScoped(snapshot.collab ?? [], 'active').rows.length)} · ${tr('collab.idleHidden')}: ${String(collabScope.hidden)} · ${tr('collab.dupMerged')}: ${String(collabScope.merged)}`)),
    collabScope.rows.length === 0
      ? txt(h, 'p', STYLES.muted, tr('empty.collabActive'))
      : collabGraphOf(h, collabScope.rows, tr),
    capMark(h, (snapshot.collab ?? []).length, PAGE_CAPS.collabLeads, tr),
    h('h3', { style: STYLES.sectionTitle }, tr('ledger.record')),
    capMark(h, snapshot.ledger.length, PAGE_CAPS.ledger, tr),
    snapshot.ledger.length === 0 ? txt(h, 'p', STYLES.muted, tr('empty.ledger')) : ledgerList(h, snapshot, tr, actions, STYLES),
    view.level === 'all' ? null : txt(h, 'p', STYLES.muted, tr('filters.level')),
  )
}

/** 巡检任务详情: the job table, with source / status / keyword filters of its own. */
function jobsOf(h: H, snapshot: UiSnapshot, view: ViewState, tr: Tr, actions: Actions): unknown {
  const jobs = filterJob(snapshot.fleet.jobs, { source: view.jobSource, status: view.jobStatus, query: view.jobQuery })
  const rows = jobs.map((row) => [
    row.sourceId,
    row.name,
    row.schedule ?? '—',
    row.lastStatus === null ? tr('jobs.notRun') : tr(stateKey(row.lastStatus)),
    streakLabel(row.greenStreak),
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
        : tableOf(h, [tr('jobs.source'), tr('jobs.name'), tr('jobs.schedule'), tr('jobs.lastStatus'), tr('jobs.streak'), tr('jobs.lastRunAt')], rows, tr, [200, 240, 140, 90, 90, 140]),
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
export function buildPage(h: H, input: PageInput, tr: Tr, actions: Actions): unknown {
  const { snapshot, view } = input
  const body = snapshot === null
    ? txt(h, 'p', STYLES.muted, tr('loading'))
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
    useEffect(run: () => () => void): void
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
      const timer = setInterval(refresh, 30_000)
      return () => {
        cancelled = true
        clearInterval(timer)
      }
    })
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
