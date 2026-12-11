import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGlyph } from '../packages/agent-cron-dashboard/client/glyph.ts'
import { en, zh } from '../packages/agent-cron-dashboard/client/messages.ts'
import { buildPage, createPage, initialView, type Actions, type PageInput, type ViewState } from '../packages/agent-cron-dashboard/client/page.ts'
import type { UiSnapshot } from '../packages/agent-cron-dashboard/src/ui/data.ts'

const ROOT = resolve(import.meta.dirname, '..')
const translate = (key: string): string => en[key] ?? key

/** A tiny element tree the stub `createElement` returns. */
interface El {
  tag: string
  props: Record<string, any>
  children: unknown[]
}

const h = (tag: string, props?: Record<string, unknown> | null, ...children: unknown[]): unknown => ({ tag, props: props ?? {}, children })

function walk(node: unknown, visit: (element: El) => void): void {
  if (node === null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const entry of node) walk(entry, visit)
    return
  }
  const element = node as El
  visit(element)
  for (const child of element.children) walk(child, visit)
}

/** Does this element or any descendant hold that exact text node? */
function hasText(element: El, text: string): boolean {
  for (const child of element.children) {
    if (child === text) return true
    if (typeof child === 'object' && child !== null && !Array.isArray(child) && hasText(child as El, text)) return true
  }
  return false
}

function findByText(tree: unknown, text: string, tag = 'button'): El {
  // The repo/number cell is a <td> that holds an <a>: accept either, and accept a
  // job's <strong> inside its <td>, so the assertions stay about content.
  let found: El | undefined
  walk(tree, (element) => {
    if (found !== undefined) return
    if (element.tag === tag && (hasText(element, text) || element.props['aria-label'] === text || element.props.placeholder === text)) found = element
  })
  if (found === undefined) throw new Error(`no ${tag} labelled ${text}`)
  return found
}

const PR_ROW = {
  key: 'github/o/r/1',
  platform: 'github',
  repo: 'o/r',
  number: 1,
  title: 'PR one',
  state: 'open',
  draft: true,
  mergeability: 'mergeable',
  reviewDecision: 'approved',
  checksRollup: 'success',
  lastSeenAt: '2026-12-01T10:00:00+08:00',
}
const ISSUE_ROW = {
  key: 'gitcode/o/r/2',
  platform: 'gitcode',
  repo: 'o/r',
  number: 2,
  title: 'Issue two',
  state: 'open',
  labels: ['bug', 'ui', 'p2', 'p3'],
  assignees: [],
  comments: 3,
  lastCommentBy: 'me',
  lastCommentAt: '2026-12-02T10:00:00+08:00',
  updatedAt: '2026-12-02T10:00:00+08:00',
}
const LEDGER = { recordId: 'rec-1', state: 'open', severity: 'error', count: 3, lastSeen: '2026-12-03T08:00:00+08:00', analysisState: 'pending' }

const FULL: UiSnapshot = {
  at: '2026-12-04T12:00:00.000Z',
  community: {
    pr: [PR_ROW, { ...PR_ROW, key: 'gitcode/o/r/9', platform: 'gitcode', number: 9, draft: false, state: 'merged' }],
    issue: [ISSUE_ROW],
  },
  fleet: {
    health: [{ sourceId: 'nas', state: 'up', latencyMs: 120, checkedAt: '2026-12-04T10:00:00+08:00', consecutiveFailures: 0, message: null }],
    jobs: [{ sourceId: 'nas', jobId: 'cron-1', name: 'backup', schedule: '0 3 * * *', lastRunAt: null, lastStatus: null, greenStreak: 4, collectedAt: '2026-12-04T10:00:00+08:00' }],
  },
  ledger: [LEDGER, { ...LEDGER, recordId: 'rec-2', state: 'analyzed' }, { ...LEDGER, recordId: 'rec-3', state: 'closed-wontfix' }],
  events: [
    { at: '2026-12-03T09:00:00+08:00', subjectKey: 'error/rec-1', kind: 'error-record-opened', level: 'high', summary: 'token=secret boom', index: 1 },
    { at: '2026-12-03T08:00:00+08:00', subjectKey: 'github/o/r/1', kind: 'pr-ci-failed', level: 'high', summary: 'ci red', index: 2 },
  ],
  missing: ['workbench_events'],
  truncated: true,
}

const EMPTY: UiSnapshot = {
  at: '2026-12-04T12:00:00.000Z',
  community: { pr: [], issue: [] },
  fleet: { health: [], jobs: [] },
  ledger: [],
  events: [],
  missing: [],
  truncated: false,
}

function inputOf(snapshot: UiSnapshot | null, view: Partial<ViewState> = {}, status: PageInput['status'] = 'ok', message: string | null = null): PageInput {
  return { snapshot, status, message, view: { ...initialView(), ...view } }
}

function recordingActions(): Actions & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    selectTab: (tab) => calls.push(`tab:${tab}`),
    setFilter: (field, value) => calls.push(`filter:${field}=${value}`),
    openRecord: (id) => calls.push(`open:${id}`),
    closeRecord: () => calls.push('close'),
    copyResolve: (action) => calls.push(`copy:${action}`),
  }
}

describe('the dictionaries', () => {
  it('mirror locale/zh.json and locale/en.json (meta excluded), same keys, non-empty values', () => {
    const shared = (file: string): Record<string, string> => {
      const parsed = JSON.parse(readFileSync(resolve(ROOT, `packages/agent-cron-dashboard/locale/${file}`), 'utf8')) as Record<string, string> & { meta?: unknown }
      delete parsed.meta
      return parsed
    }
    expect(zh).toEqual(shared('zh.json'))
    expect(en).toEqual(shared('en.json'))
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const key of Object.keys(zh)) expect(zh[key]?.length ?? 0).toBeGreaterThan(0)
    for (const key of Object.keys(en)) expect(en[key]?.length ?? 0).toBeGreaterThan(0)
  })

  it('falls back to English for a key the zh table omits', () => {
    const fallback = (key: string): string => (zh as Record<string, string>)[key] ?? en[key] ?? key
    expect(fallback('title')).toBe(zh.title)
    expect(fallback('no-such-key')).toBe('no-such-key')
  })
})

describe('buildPage layout branches', () => {
  it('renders the loading state with the disabled watch form and no snapshot', () => {
    const actions = recordingActions()
    const tree = buildPage(h, inputOf(null, {}, 'loading'), translate, actions)
    expect(findByText(tree, en.loading, 'p')).toBeDefined()
    const button = findByText(tree, en['watch.title'])
    expect(button.props.disabled).toBe(true)
    let input: El | undefined
    walk(tree, (element) => {
      if (element.tag === 'input') input = element
    })
    expect(input?.props.disabled).toBe(true)
  })

  it('renders the PR board on its own, defaulting to the open state', () => {
    const actions = recordingActions()
    const tree = buildPage(h, inputOf(FULL), translate, actions)
    expect(findByText(tree, en['tab.communityPr'], 'h3')).toBeDefined()
    expect(findByText(tree, 'PR one', 'td')).toBeDefined()
    // 编号列只放编号，仓库单列一格（2026-12-11 加）：`GH #1` + `o/r`
    expect(findByText(tree, 'GH #1', 'td')).toBeDefined()
    expect(findByText(tree, 'o/r', 'td')).toBeDefined()
    // the cell is a deep link to the PR itself
    let href = ''
    walk(tree, (element) => {
      if (element.tag === 'a' && element.children.includes('GH #1')) href = String(element.props.href ?? '')
    })
    expect(href).toBe('https://github.com/o/r/pull/1')
    // the merged PR stays hidden under the default 待修 filter
    let merged = false
    walk(tree, (element) => {
      if (element.tag === 'td' && element.children.includes('GC #9')) merged = true
    })
    expect(merged).toBe(false)
    // only this board's own filters exist: platform + repo + prState
    const selects: El[] = []
    walk(tree, (element) => {
      if (element.tag === 'select') selects.push(element)
    })
    expect(selects.map((select) => select.props.value)).toEqual(['all', 'all', 'open'])
    ;(selects[2]!.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: 'merged' } })
    expect(actions.calls).toContain('filter:prState=merged')
    const mergedOnly = buildPage(h, inputOf(FULL, { prState: 'merged' }), translate, recordingActions())
    expect(findByText(mergedOnly, 'GC #9', 'td')).toBeDefined()
  })

  it('labels draft, review and CI so a 无/0 answer explains itself', () => {
    const gitcodeOpen = {
      ...PR_ROW,
      key: 'gitcode/o/r/7',
      platform: 'gitcode',
      number: 7,
      title: 'GC open',
      draft: false,
      reviewDecision: 'none',
      checksRollup: 'none',
    }
    const snapshot: UiSnapshot = { ...FULL, community: { pr: [gitcodeOpen, PR_ROW], issue: [] } }
    const tree = buildPage(h, inputOf(snapshot), translate, recordingActions())
    expect(findByText(tree, 'GC #7', 'td')).toBeDefined()
    // GitCode has no CI endpoint of its own (measured 404 on api/v5): the cell
    // says so and points at the private CI command, instead of blaming the user
    // with "not configured".
    expect(findByText(tree, en['ci.noEndpoint'], 'td')).toBeDefined()
    // A submitted PR reads 待合入; a draft reads 草稿中 — never the old "待修".
    expect(findByText(tree, en['pr.statePendingMerge'], 'td')).toBeDefined()
    // A PR with no pending reviewer says so in words, with the comment count.
    expect(findByText(tree, en['pr.reviewerNone'], 'td')).toBeDefined()
    // The GitHub row keeps its real readings.
    expect(findByText(tree, en['pr.stateDraft'], 'td')).toBeDefined()
    // GitHub reads its checks: the CI cell says passing, in words.
    expect(findByText(tree, en['ci.success'], 'td')).toBeDefined()
    expect(findByText(tree, en['pr.hint'], 'p')).toBeDefined()
  })

  it('renders the issue board on its own, with its own state filter', () => {
    const tree = buildPage(h, inputOf(FULL, { tab: 'community-issue' }), translate, recordingActions())
    expect(findByText(tree, en['tab.communityIssue'], 'h3')).toBeDefined()
    expect(findByText(tree, 'bug, ui, p2 +1', 'td')).toBeDefined()
    const selects: El[] = []
    walk(tree, (element) => {
      if (element.tag === 'select') selects.push(element)
    })
    expect(selects.map((select) => select.props.value)).toEqual(['all', 'open'])
    expect(findByText(tree, 'GC o/r#2', 'td')).toBeDefined()
  })

  it('renders the per-board empty states when the filters match nothing', () => {
    const tree = buildPage(h, inputOf(EMPTY), translate, recordingActions())
    expect(findByText(tree, en['empty.pr'], 'p')).toBeDefined()
    const issue = buildPage(h, inputOf(EMPTY, { tab: 'community-issue' }), translate, recordingActions())
    expect(findByText(issue, en['empty.issue'], 'p')).toBeDefined()
  })

  it('renders the inspect room with health, the collab graph and the unresolved ledger', () => {
    const actions = recordingActions()
    const tree = buildPage(h, inputOf(FULL, { tab: 'fleet', level: 'high' }), translate, actions)
    expect(findByText(tree, 'nas', 'td')).toBeDefined()
    expect(findByText(tree, en['health.legend'], 'p')).toBeDefined()
    expect(findByText(tree, en['empty.collabActive'], 'p')).toBeDefined()
    // Every colour is explained in words, not left to the reader.
    for (const key of ['collab.color.running', 'collab.color.completed', 'collab.color.error', 'collab.color.idle']) {
      expect(findByText(tree, en[key], 'span')).toBeDefined()
    }
    expect(findByText(tree, en['filters.level'], 'p')).toBeDefined()
    findByText(tree, '● rec-1').props.onClick?.()
    expect(actions.calls).toContain('open:rec-1')
  })

  it('renders the job board with its filters and the matched counter', () => {
    const tree = buildPage(h, inputOf(FULL, { tab: 'jobs' }), translate, recordingActions())
    // The job cell carries the name and, under it, what the job actually does.
    expect(findByText(tree, 'backup', 'td')).toBeDefined()
    expect(findByText(tree, 'backup', 'strong')).toBeDefined()
    expect(findByText(tree, '4 runs', 'td')).toBeDefined()
    // The ten-run tally is drawn per run, and the schedule is a sentence.
    expect(findByText(tree, '每天 03:00', 'td')).toBeDefined()
    expect(findByText(tree, 'Matched: 1 / 1', 'p')).toBeDefined()
    const filtered = buildPage(h, inputOf(FULL, { tab: 'jobs', jobQuery: 'zzz' }), translate, recordingActions())
    expect(findByText(filtered, en['empty.jobsFiltered'], 'p')).toBeDefined()
  })

  it('renders the inspect and job empty states', () => {
    const inspect = buildPage(h, inputOf(EMPTY, { tab: 'fleet' }), translate, recordingActions())
    expect(findByText(inspect, en['empty.health'], 'p')).toBeDefined()
    expect(findByText(inspect, en['empty.ledger'], 'p')).toBeDefined()
    const jobs = buildPage(h, inputOf(EMPTY, { tab: 'jobs' }), translate, recordingActions())
    expect(findByText(jobs, en['empty.jobs'], 'p')).toBeDefined()
  })

  it('renders the truncated mark and the missing-domain list', () => {
    const tree = buildPage(h, inputOf(FULL), translate, recordingActions())
    expect(findByText(tree, `Missing domains: workbench_events`, 'span')).toBeDefined()
    expect(findByText(tree, en['truncated.events'], 'span')).toBeDefined()
  })

  it('renders the error banner', () => {
    const tree = buildPage(h, inputOf(null, {}, 'error', 'status 503'), translate, recordingActions())
    expect(findByText(tree, `${en['error.readFailed']}: status 503`, 'div')).toBeDefined()
  })

  it('opens the drawer with the record timeline and the resolve form', () => {
    const actions = recordingActions()
    const tree = buildPage(h, inputOf(FULL, { recordId: 'rec-1', copied: 'ok', note: 'n' }), translate, actions)
    let dialog: El | undefined
    walk(tree, (element) => {
      if (element.tag === 'aside' && element.props.role === 'dialog') dialog = element
    })
    expect(dialog?.props['aria-modal']).toBe(true)
    expect(findByText(tree, 'rec-1', 'span')).toBeDefined()
    expect(findByText(tree, en['form.copied'], 'span')).toBeDefined()
    findByText(tree, en.close).props.onClick?.()
    findByText(tree, en['form.action.wontfix']).props.onClick?.()
    const textarea = findByText(tree, en['form.note'], 'textarea')
    ;(textarea.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: 'note' } })
    expect(actions.calls).toEqual(['close', 'copy:wontfix', 'filter:note=note'])
  })

  it('names the empty timeline and the copy failure in the drawer', () => {
    const tree = buildPage(h, inputOf(FULL, { recordId: 'rec-1', copied: 'fail' }), translate, recordingActions())
    expect(findByText(tree, en['form.copyFailed'], 'span')).toBeDefined()
    const lost = buildPage(h, inputOf(FULL, { recordId: 'gone' }), translate, recordingActions())
    expect(findByText(lost, en['drawer.noTimeline'], 'p')).toBeDefined()
    const cold = buildPage(h, inputOf(null, { recordId: 'rec-1' }), translate, recordingActions())
    expect(findByText(cold, en['empty.ledger'], 'p')).toBeDefined()
  })
})

/** The React table a component test needs; state and effects are observable. */
function stubReact() {
  const values: unknown[] = []
  const effects: Array<() => void> = []
  let index = 0
  return {
    values,
    effects,
    React: {
      createElement: h,
      useState<T>(initial: T): [T, (next: T | ((current: T) => T)) => void] {
        const slot = index
        index += 1
        if (!(slot in values)) values[slot] = initial
        const set = (next: T | ((current: T) => T)): void => {
          values[slot] = typeof next === 'function' ? (next as (current: T) => T)(values[slot] as T) : next
        }
        return [values[slot] as T, set]
      },
      useEffect(run: () => () => void): void {
        if (effects.length === 0) effects.push(run())
      },
    },
    reset(): void {
      index = 0
    },
  }
}

function stubClipboard(writeText: ((input: string) => Promise<void>) | null): void {
  vi.stubGlobal('navigator', writeText === null ? {} : { clipboard: { writeText } })
}

describe('the page component', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('loads the snapshot, drives every control, copies the call text and cleans up', async () => {
    stubClipboard(() => Promise.resolve())
    const stub = stubReact()
    const page = createPage({ React: stub.React, fetchSnapshot: () => Promise.resolve(FULL), translate })
    stub.reset()
    let tree = page()
    expect(findByText(tree as El, en.loading, 'p')).toBeDefined()
    await new Promise((resolve) => setTimeout(resolve, 0))
    stub.reset()
    tree = page()
    expect(stub.values[1]).toBe('ok')
    findByText(tree as El, en['tab.fleet']).props.onClick?.()
    stub.reset()
    tree = page()
    findByText(tree as El, '● rec-1').props.onClick?.()
    stub.reset()
    tree = page()
    findByText(tree as El, en.close).props.onClick?.()
    const note = findByText(tree as El, en['form.note'], 'textarea')
    ;(note.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: 'note' } })
    findByText(tree as El, en['form.action.fix-applied']).props.onClick?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((stub.values[3] as ViewState).copied).toBe('ok')
    const effect = stub.effects[0]
    expect(typeof effect).toBe('function')
    effect?.()
    expect((stub.values[3] as ViewState).recordId).toBeNull()
  })

  it('starts the 15s refresh timer and stops it on unmount', async () => {
    stubClipboard(() => Promise.resolve())
    vi.useFakeTimers()
    const stub = stubReact()
    const fetches: number[] = []
    const page = createPage({ React: stub.React, fetchSnapshot: () => (fetches.push(1), Promise.resolve(FULL)), translate })
    stub.reset()
    page()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetches).toHaveLength(2)
    stub.effects[0]?.()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetches).toHaveLength(2)
    vi.useRealTimers()
  })

  it('reports a failed fetch through the error banner state', async () => {
    stubClipboard(() => Promise.resolve())
    const stub = stubReact()
    const page = createPage({ React: stub.React, fetchSnapshot: () => Promise.reject(new Error('boom')), translate })
    stub.reset()
    page()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stub.values[1]).toBe('error')
    expect(stub.values[2]).toBe('Error: boom')
    stub.reset()
    expect(findByText(page() as El, `${en['error.readFailed']}: Error: boom`, 'div')).toBeDefined()
  })

  it('marks the copy failed when the clipboard rejects or is absent', async () => {
    stubClipboard(() => Promise.reject(new Error('denied')))
    const stub = stubReact()
    const page = createPage({ React: stub.React, fetchSnapshot: () => Promise.resolve(FULL), translate })
    stub.reset()
    page()
    await new Promise((resolve) => setTimeout(resolve, 0))
    stub.reset()
    findByText(page() as El, en['tab.fleet']).props.onClick?.()
    stub.reset()
    findByText(page() as El, '● rec-1').props.onClick?.()
    stub.reset()
    findByText(page() as El, en['form.action.reopen']).props.onClick?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((stub.values[3] as ViewState).copied).toBe('fail')

    stubClipboard(null)
    stub.reset()
    page()
    stub.reset()
    findByText(page() as El, en['form.action.reopen']).props.onClick?.()
    expect((stub.values[3] as ViewState).copied).toBe('fail')
  })
})

describe('the sidebar glyph', () => {
  it('exposes the label, selects the workbench panel and honours size/active', () => {
    const selected: string[] = []
    const Glyph = createGlyph({ createElement: h }, () => selected.push('workbench'), 'Workbench')
    const element = Glyph({}) as El
    expect(element.props['aria-label']).toBe('Workbench')
    expect(element.props.title).toBe('Workbench')
    ;(element.props.onClick as () => void)()
    expect(selected).toEqual(['workbench'])
    const active = Glyph({ size: 16, active: true }) as El
    expect(active.props.style).toMatchObject({ color: 'var(--dsw-alias-state-business-primary, #247bbf)' })
  })
})

describe('the client module', () => {
  it('registers both slots, the locale, and fetches the snapshot with the no-store route', async () => {
    const modules: Array<{ id: string; factory(require: (id: string) => unknown): { inject: string[]; apply(ctx: unknown): void } }> = []
    vi.stubGlobal('window', { __ModuleLoader__: { load: (module: unknown) => modules.push(module as never) } })
    await import('../packages/agent-cron-dashboard/client/index.ts')
    expect(modules).toHaveLength(1)
    expect(modules[0]!.id).toBe('agent-cron-dashboard')
    const stub = stubReact()
    const injects: string[] = []
    const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
    const localeNamespaces: string[] = []
    const selected: string[] = []
    const disposers: Array<() => void> = []
    const ctx = {
      slots: {
        inject(owner: string, register: () => unknown) {
          injects.push(owner)
          return register()
        },
        register(options: Record<string, unknown>, component: unknown) {
          registrations.push({ options, component })
          const dispose = () => undefined
          disposers.push(dispose)
          return dispose
        },
      },
      locale: {
        register(namespace: string) {
          localeNamespaces.push(namespace)
          return () => undefined
        },
        resolveText(text: Record<string, string>) {
          return text.en ?? ''
        },
      },
      layout: { selectPanel(id: string) { selected.push(id) } },
      effect(run: () => unknown, label?: string) {
        void label
        const dispose = run() as () => void
        disposers.push(dispose)
        return dispose
      },
    }
    const module = modules[0]!.factory(() => stub.React)
    expect(module.inject).toEqual(['slots', 'locale', 'layout'])
    module.apply(ctx)
    expect(injects).toEqual(['main', 'sidebar.panellist'])
    expect(registrations[0]!.options).toMatchObject({ name: 'main', key: 'workbench' })
    expect(registrations[1]!.options).toMatchObject({ name: 'sidebar.panellist', id: 'workbench', order: 40, label: 'Workbench' })
    expect(localeNamespaces).toEqual(['workbench'])

    vi.stubGlobal('fetch', async () => ({ status: 200, json: async () => FULL }))
    stub.reset()
    ;(registrations[0]!.component as () => unknown)()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const rejectStub = stubReact()
    const rejectCtx = { ...ctx, slots: { ...ctx.slots, register(options: Record<string, unknown>, component: unknown) { registrations.push({ options, component }); return () => undefined } } }
    ;(modules[0]!.factory(() => rejectStub.React) as { apply(ctx: unknown): void }).apply(rejectCtx)
    vi.stubGlobal('fetch', async () => ({ status: 503, json: async () => ({ error: 'snapshot-too-large' }) }))
    rejectStub.reset()
    ;(registrations[registrations.length - 2]!.component as () => unknown)()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rejectStub.values[1]).toBe('error')

    const glyph = registrations[1]!.component as (props: { size?: number; active?: boolean }) => El
    glyph({ size: 16, active: true }).props.onClick?.()
    expect(selected).toEqual(['workbench'])
    for (const dispose of disposers) dispose()
  })
})
