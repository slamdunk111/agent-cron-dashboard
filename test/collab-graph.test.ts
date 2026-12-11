import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { FleetSourceConfig } from '../contracts/fleet-source.ts'
import { AgentStatusSshAdapter } from '../packages/agent-cron-dashboard/src/fleet/agent-status-ssh.ts'
import type { RunRemote } from '../packages/agent-cron-dashboard/src/fleet/ssh-exec.ts'
import { collabGraphOf, collabColor } from '../packages/agent-cron-dashboard/client/page.ts'
import type { CollabRow } from '../packages/agent-cron-dashboard/src/ui/p7-routes.ts'

const PROBE_PATH = fileURLToPath(new URL('../packages/agent-cron-dashboard/assets/agent_status_probe.py', import.meta.url))
const NOW = new Date('2026-12-08T11:00:00.000Z')
const ISO = '2026-12-08T10:00:00.000Z'

/** Minimal node tree matching page.ts's `H` signature. */
const h = (tag: string, props?: Record<string, unknown> | null, ...children: unknown[]): unknown => ({ tag, props: props ?? {}, children })

function config(id = 'agent-node-a'): FleetSourceConfig {
  return { id, kind: 'agent-status-ssh', label: 'node-a', ssh: { host: 'node-a' } }
}

/** A canned probe run: answers one JSON body, never spawns ssh. */
function stubAdapter(body: unknown, code = 0): AgentStatusSshAdapter {
  const run: RunRemote = async () => ({ code, stdout: code === 0 ? JSON.stringify(body) : '', stderr: '' })
  return new AgentStatusSshAdapter({ config: config(), run, probeScript: 'x', machine: 'node-a', now: () => NOW })
}

/** One lead row of a synthetic probe collab section. */
function lead(sessionId: string, workers: object[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionId,
    title: `lead-${sessionId.slice(0, 6)}`,
    model: 'glm-5.3-flash',
    state: 'running',
    cwd: '/tmp/proj',
    startedAt: ISO,
    lastActivityAt: ISO,
    waitingOn: { children: workers.length, background: 0, human: 0 },
    workers,
    ...extra,
  }
}

function worker(taskId: string, status: string): Record<string, unknown> {
  return { taskId, name: `task-${taskId}`, category: 'quick', model: 'halogen-qwen4', status, depth: 1, startedAt: ISO, terminalAt: status === 'running' ? null : ISO, lastActivityAt: ISO }
}

describe('agent_status_probe collab section (live fixture tree)', () => {
  const home = mkdtempSync(join(tmpdir(), 'collab-probe-'))
  const sessionsDir = join(home, '.omo', 'agent', 'sessions', '--tmp-proj--')
  mkdirSync(sessionsDir, { recursive: true })
  const leadId = '01a243a8-6264-714a-bb1d-926d1a015cd3'
  const sessionFile = join(sessionsDir, `2026-12-08T09-00-00-000Z_${leadId}.jsonl`)
  writeFileSync(sessionFile, [
    JSON.stringify({ type: 'session', version: 3, id: leadId, timestamp: '2026-12-08T09:00:00.000Z', cwd: '/tmp/proj', title: 'board lead' }),
    JSON.stringify({ type: 'custom', customType: 'session-lifecycle', data: { state: 'running', role: 'root', rootSessionId: leadId, waitingOn: { children: 2, background: 1, human: 0 }, since: '2026-12-08T09:00:07.000Z' } }),
    JSON.stringify({ type: 'message', message: { role: 'assistant', model: 'glm-5.3-flash', timestamp: 1796701200000 } }),
  ].join('\n') + '\n')
  const tasksDir = join(home, '.omo', 'agent', 'projects', 'proj-a', 'senpi-task', 'tasks')
  mkdirSync(tasksDir, { recursive: true })
  writeFileSync(join(tasksDir, 'st_worker1.json'), JSON.stringify({ task_id: 'st_worker1', name: 'impl', category: 'deep-low', status: 'completed', residency_state: 'disposed', execution_mode: 'in-process', depth: 1, model: 'halogen-qwen4', parent_session_id: leadId, root_session_id: leadId, created_at: ISO, started_at: ISO, terminal_at: ISO, updated_at: ISO }))
  writeFileSync(join(tasksDir, 'st_worker2.json'), JSON.stringify({ task_id: 'st_worker2', name: 'review', category: 'quick', status: 'error', residency_state: 'resident', execution_mode: 'in-process', depth: 1, model: 'halogen-qwen4', parent_session_id: leadId, root_session_id: leadId, created_at: ISO, started_at: ISO, terminal_at: ISO, updated_at: ISO }))
  const orphanTask = join(home, '.omo', 'agent', 'projects', 'proj-b', 'senpi-task', 'tasks')
  mkdirSync(orphanTask, { recursive: true })
  writeFileSync(join(orphanTask, 'st_orphan.json'), JSON.stringify({ task_id: 'st_orphan', name: 'lost', category: 'quick', status: 'completed', depth: 1, model: 'm', parent_session_id: '01agone-0000', root_session_id: '01agone-0000', created_at: ISO, started_at: ISO, terminal_at: ISO, updated_at: ISO }))

  it('groups workers under their lead via parent_session_id and names orphans', () => {
    const body = execFileSync('python3', [PROBE_PATH, '--home=.', `--now-ms=${String(NOW.getTime())}`, '--machine=selftest'], { encoding: 'utf8', timeout: 60_000, cwd: home })
    const report = JSON.parse(body) as { collab: { present: boolean; truncated: boolean; leads: Array<{ sessionId: string; workers: Array<{ taskId: string | null }>; state: string; model: string | null; waitingOn: { children: number } }> } }
    expect(report.collab.present).toBe(true)
    const main = report.collab.leads.find((row) => row.sessionId === leadId)
    expect(main).toBeDefined()
    expect(main?.workers.map((worker) => worker.taskId).sort()).toEqual(['st_worker1', 'st_worker2'])
    expect(main?.state).toBe('running')
    expect(main?.model).toBe('glm-5.3-flash')
    expect(main?.waitingOn.children).toBe(2)
    const gone = report.collab.leads.find((row) => row.sessionId === '01agone-0000')
    expect(gone).toBeDefined()
    expect(gone?.state).toBe('unknown')
    expect(gone?.workers.map((worker) => worker.taskId)).toEqual(['st_orphan'])
  })

  it('names the absence of the omo tree instead of crashing', () => {
    const body = execFileSync('python3', [PROBE_PATH, '--home=absent', `--now-ms=${String(NOW.getTime())}`, '--machine=selftest'], { encoding: 'utf8', timeout: 60_000, cwd: home })
    const report = JSON.parse(body) as { collab: { present: boolean; leads: unknown[] } }
    expect(report.collab).toEqual({ present: false, truncated: false, leads: [] })
  })
})

describe('adapter fetchCollab', () => {
  const collab = { present: true, truncated: true, leads: [lead('01a243a8-abcd', [worker('st_1', 'running'), worker('st_2', 'error')]), lead('01childless-0000', [], { state: 'idle', model: null, title: null })] }

  it('projects one typed row per lead, childless included, truncation carried', async () => {
    const rows = await stubAdapter({ machine: 'node-a', engines: {}, collab }).fetchCollab()
    expect(rows).toHaveLength(2)
    expect(rows[0]?.leadId).toBe('01a243a8-abcd')
    expect(rows[0]?.workers.map((worker) => worker.taskId)).toEqual(['st_1', 'st_2'])
    expect(rows[0]?.truncated).toBe(true)
    expect(rows[1]?.leadId).toBe('01childless-0000')
    expect(rows[1]?.workers).toEqual([])
    expect(rows[1]?.leadState).toBe('idle')
  })

  it('emits zero rows for a collab-less probe (never throws)', async () => {
    const rows = await stubAdapter({ machine: 'node-a', engines: {} }).fetchCollab()
    expect(rows).toEqual([])
  })

  it('emits zero rows when the probe itself fails', async () => {
    const rows = await stubAdapter({}, 1).fetchCollab()
    expect(rows).toEqual([])
  })
})

describe('collab board tree', () => {
  const row: CollabRow = {
    sourceId: 'agent-node-a',
    machine: 'node-a',
    leadId: '01lead',
    leadTitle: 'board lead',
    leadModel: 'glm-5.3-flash',
    leadState: 'running',
    leadCwd: '/home/user/dev/dsh-dev',
    leadStartedAt: ISO,
    leadOrigin: 'interactive',
    leadFirstPrompt: 'board lead first prompt',
    leadLastSay: null,
    leadStageText: null,
    leadStageEvidence: null,
    leadDigest: null,
    leadLastUser: null,
    leadLastActivityAt: ISO,
    waitingChildren: 2,
    waitingBackground: 0,
    waitingHuman: 0,
    truncated: false,
    workers: [
      { taskId: 'st_1', name: 'impl', category: 'deep-low', model: 'halogen', status: 'running', depth: 1, startedAt: ISO, terminalAt: null, lastActivityAt: ISO },
      { taskId: 'st_2', name: 'review', category: 'quick', model: 'halogen', status: 'error', depth: 1, startedAt: ISO, terminalAt: ISO, lastActivityAt: ISO },
    ],
  }

  const tr = (key: string): string => key

  interface Node { tag: string; props: Record<string, unknown>; children: unknown[] }

  const flatten = (tree: unknown): Node[] => {
    const out: Node[] = []
    const walk = (node: unknown): void => {
      const item = node as Partial<Node>
      if (item?.props !== undefined) out.push(item as Node)
      for (const child of item?.children ?? []) walk(child)
    }
    walk(tree)
    return out
  }

  const texts = (tree: unknown): string[] => flatten(tree)
    .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string'))

  it('stacks one block per machine top to bottom, never side by side', () => {
    const third: CollabRow = { ...row, machine: 'node-d', leadId: '01mac' }
    const tree = collabGraphOf(h, [row, third], tr) as Node
    // The board is a vertical flex column: machine N+1 always goes under machine N.
    expect(tree.props.className).toBe('collab-board')
    expect((tree.props.style as Record<string, unknown>).flexDirection).toBe('column')
    const lanes = flatten(tree).filter((node) => node.props.className === 'collab-lane')
    expect(lanes.map((lane) => lane.props['data-machine']).sort()).toEqual(['node-a', 'node-d'])
  })

  it('keeps every machine full width (no shrinking with more machines)', () => {
    const lanes = flatten(collabGraphOf(h, [row, { ...row, machine: 'b', leadId: 'b' }, { ...row, machine: 'c', leadId: 'c' }], tr))
      .filter((node) => node.props.className === 'collab-lane')
    expect(lanes).toHaveLength(3)
    for (const lane of lanes) {
      // No fixed pixel width and no horizontal offset: the block reflows.
      const style = lane.props.style as Record<string, unknown>
      expect(style.width).toBeUndefined()
      expect(style.flex).toBeUndefined()
    }
  })

  it('renders one chip per worker, the failed one in the error colour', () => {
    const nodes = flatten(collabGraphOf(h, [row], tr))
    // The wrapper div is `collab-workers`; a chip's own class list contains `collab-worker`.
    const chips = nodes.filter((node) => String(node.props.className ?? '').split(' ').includes('collab-worker'))
    expect(chips).toHaveLength(2)
    const failed = chips.find((node) => String(node.props.className).includes('collab-worker-error'))
    expect((failed?.props.style as Record<string, unknown>).color).toBe(collabColor('error'))
    // The chip text carries the state word and the terminal time: that is the "why red".
    expect(texts(failed).join(' ')).toContain('state.error')
  })

  it('spells out the card: title, state, model, dir, started, recent, session id', () => {
    const all = texts(collabGraphOf(h, [row], tr)).join('\n')
    expect(all).toContain('board lead')
    expect(all).toContain('state.running')
    expect(all).toContain('glm-5.3-flash')
    expect(all).toContain('collab.dir')
    expect(all).toContain('/home/user/dev/dsh-dev')
    expect(all).toContain('collab.started')
    expect(all).toContain('collab.recent')
    expect(all).toContain('collab.session')
    expect(all).toContain('01lead')
    // The tally names the three buckets so "2 个子任务" can never hide a failure.
    expect(all).toContain('collab.workersUnit')
  })

  it('spells out who opened the session and what it was asked to do', () => {
    const all = texts(collabGraphOf(h, [row], tr)).join('\n')
    // "Mac mini 怎么有个 tmp 啊？谁起的？" — origin word + first prompt, on the card.
    expect(all).toContain('collab.origin')
    expect(all).toContain('collab.originInteractive')
    expect(all).toContain('collab.prompt')
    expect(all).toContain('board lead first prompt')
  })

  it('opens the child tasks as a top-down tree: one row each off a vertical trunk', () => {
    const nodes = flatten(collabGraphOf(h, [row], tr))
    const children = nodes.find((node) => node.props.className === 'collab-children')
    expect(children).toBeDefined()
    const style = children?.props.style as Record<string, unknown>
    // Vertical column, with the trunk drawn as the left rail of the column.
    expect(style.flexDirection).toBe('column')
    expect(String(style.borderLeft)).toContain('1px solid')
    const rows = nodes.filter((node) => node.props.className === 'collab-worker-row')
    expect(rows).toHaveLength(2)
    // Elbows ├/└ hang each child off the trunk instead of crossing lanes.
    const elbows = nodes.filter((node) => node.props.className === 'collab-elbow').map((node) => node.children.join(''))
    expect(elbows).toEqual(['├', '└'])
  })

  it('says out loud that a childless card has nothing to connect', () => {
    const childless: CollabRow = { ...row, workers: [] }
    const all = texts(collabGraphOf(h, [childless], tr)).join('\n')
    expect(all).toContain('collab.childless')
    expect(all).toContain('collab.noEdge')
  })

  it('shows a named empty state when no leads exist', () => {
    const tree = collabGraphOf(h, [], tr) as Node
    expect(tree.children).toContain('empty.collab')
  })

  it('maps the four status buckets to distinct colors', () => {
    expect(collabColor('running')).not.toBe(collabColor('completed'))
    expect(collabColor('completed')).not.toBe(collabColor('error'))
    expect(collabColor(null)).toBe(collabColor('unknown'))
  })
})
