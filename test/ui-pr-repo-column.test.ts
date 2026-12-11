import { describe, expect, it } from 'vitest'
import { en } from '../packages/agent-cron-dashboard/client/messages.ts'
import { buildPage, initialView, type Actions, type PageInput, type ViewState } from '../packages/agent-cron-dashboard/client/page.ts'
import { filterPr, reposOf, type PrRow, type UiSnapshot } from '../packages/agent-cron-dashboard/src/ui/data.ts'

// 2026-12-11 owner：PR 汇总页要能一眼看出这条 PR 属于哪个仓，并且按仓筛。
// 起因是 #1262 连着 #1268、#1272 混在一张表里，翻半天才认出哪个仓的。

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

function findAll(tree: unknown, predicate: (element: El) => boolean): El[] {
  const hits: El[] = []
  walk(tree, (element) => {
    if (predicate(element)) hits.push(element)
  })
  return hits
}

function rowOf(repo: string, number: number, state = 'open'): PrRow {
  return {
    key: `gitcode/${repo}/${number}`,
    platform: 'gitcode',
    repo,
    number,
    title: `PR ${number}`,
    state,
    draft: false,
    mergeability: 'mergeable',
    reviewDecision: 'review_required',
    checksRollup: 'success',
    lastSeenAt: '2026-12-11T10:00:00+08:00',
  }
}

const ROWS: PrRow[] = [rowOf('Ascend-SACT/forecast-model-migration', 1262), rowOf('slamdunk111/omo-master-harness', 9)]

const FULL: UiSnapshot = {
  at: '2026-12-11T17:00:00.000Z',
  community: { pr: ROWS, issue: [] },
  fleet: { health: [], jobs: [] },
  ledger: [],
  events: [],
  missing: [],
  truncated: false,
}

const translate = (key: string): string => en[key] ?? key

function inputOf(view: Partial<ViewState> = {}): PageInput {
  return { snapshot: FULL, status: 'ok', message: null, view: { ...initialView(), ...view } }
}

function actions(): Actions {
  return {
    selectTab: () => undefined,
    setFilter: () => undefined,
    openRecord: () => undefined,
    closeRecord: () => undefined,
    copyResolve: () => undefined,
  }
}

const filters = (prRepo: string) => ({ platform: 'all', prState: 'all', issueState: 'open', level: 'all', prRepo })

describe('PR 列表按仓库看', () => {
  it('reposOf 去重并排序', () => {
    expect(reposOf(ROWS)).toEqual(['Ascend-SACT/forecast-model-migration', 'slamdunk111/omo-master-harness'])
    expect(reposOf([...ROWS, rowOf('Ascend-SACT/forecast-model-migration', 1272)])).toEqual([
      'Ascend-SACT/forecast-model-migration',
      'slamdunk111/omo-master-harness',
    ])
  })

  it('filterPr 认具体仓库，all 放行全部', () => {
    expect(filterPr(ROWS, filters('all')).length).toBe(2)
    expect(filterPr(ROWS, filters('slamdunk111/omo-master-harness')).map((row) => row.number)).toEqual([9])
    expect(filterPr(ROWS, filters('no/such')).length).toBe(0)
  })

  it('老调用方不带 prRepo 也不会被卡住', () => {
    const legacy = { platform: 'all', prState: 'all', issueState: 'open', level: 'all' } as any
    expect(filterPr(ROWS, legacy).length).toBe(2)
  })

  it('表里单列仓库名，编号那列只管点开', () => {
    const tree = buildPage(h, inputOf(), translate, actions())
    const headers = findAll(tree, (el) => el.tag === 'th').map((el) => el.children.join(''))
    expect(headers).toContain(translate('pr.repoName'))
  })

  it('仓库下拉里列出去重后的仓，选中后表里只剩该仓', () => {
    const tree = buildPage(h, inputOf(), translate, actions())
    const selects = findAll(tree, (el) => el.tag === 'select' && el.props.value === 'all')
    const repoSelect = selects.find((el) => findAll(el, (o) => o.tag === 'option').some((o) => o.props.value === 'slamdunk111/omo-master-harness'))
    expect(repoSelect, 'missing repo select').toBeDefined()
    const values = findAll(repoSelect as El, (o) => o.tag === 'option').map((o) => o.props.value)
    expect(values).toEqual(['all', 'Ascend-SACT/forecast-model-migration', 'slamdunk111/omo-master-harness'])
  })

  it('选了仓以后表体只剩一行', () => {
    const tree = buildPage(h, inputOf({ prRepo: 'slamdunk111/omo-master-harness' }), translate, actions())
    const bodyRows = findAll(tree, (el) => el.tag === 'tbody').flatMap((el) => findAll(el, (tr) => tr.tag === 'tr'))
    expect(bodyRows.length).toBe(1)
  })
})
