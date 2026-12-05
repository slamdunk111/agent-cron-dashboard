import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { en, zh } from '../packages/agent-cron-dashboard/client/messages.ts'
import { buildPage, initialView, type Actions, type PageInput } from '../packages/agent-cron-dashboard/client/page.ts'
import type { UiSnapshot } from '../packages/agent-cron-dashboard/src/ui/data.ts'

const ROOT = resolve(import.meta.dirname, '..')
const h = (tag: string, props?: Record<string, unknown> | null, ...children: unknown[]): unknown => ({ tag, props: props ?? {}, children })
const noActions: Actions = {
  selectTab: () => undefined,
  setFilter: () => undefined,
  openRecord: () => undefined,
  closeRecord: () => undefined,
  copyResolve: () => undefined,
}

const shared = (file: string): Record<string, string> => {
  const parsed = JSON.parse(readFileSync(resolve(ROOT, `packages/agent-cron-dashboard/locale/${file}`), 'utf8')) as Record<string, string> & { meta?: unknown }
  delete parsed.meta
  return parsed
}

/** A fleet snapshot whose only job run finished ok (FleetRunStatus = 'ok'). */
const okJobSnapshot: UiSnapshot = {
  at: '2026-12-05T12:00:00.000Z',
  community: { pr: [], issue: [] },
  fleet: {
    health: [],
    jobs: [{ sourceId: 'nas', jobId: 'cron-1', name: 'backup', schedule: '0 3 * * *', lastRunAt: '2026-12-05T03:00:00+08:00', lastStatus: 'ok', greenStreak: 9, collectedAt: '2026-12-05T04:00:00+08:00' }],
  },
  ledger: [],
  events: [],
  missing: [],
  truncated: false,
}

function pageOf(snapshot: UiSnapshot, translate: (key: string) => string): unknown {
  const input: PageInput = { snapshot, status: 'ok', message: null, view: { ...initialView(), tab: 'fleet' } }
  return buildPage(h, input, translate, noActions)
}

describe('locale state words (P8-02)', () => {
  it('test_locale_state_ok_present: state.ok is in all four dictionaries, non-empty, key sets equal', () => {
    const files = { zh: shared('zh.json'), en: shared('en.json') }
    for (const [side, dict] of [['messages.zh', zh], ['messages.en', en]] as [string, Record<string, string>][]) {
      expect({ side, ok: dict['state.ok'] ?? '' }).not.toEqual({ side, ok: '' })
    }
    for (const [side, dict] of [['locale.zh', files.zh], ['locale.en', files.en]] as [string, Record<string, string>][]) {
      expect({ side, ok: dict['state.ok'] ?? '' }).not.toEqual({ side, ok: '' })
    }
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(files.zh).sort()).toEqual(Object.keys(files.en).sort())
    expect(Object.keys(zh).sort()).toEqual(Object.keys(files.zh).sort())
  })

  it('test_status_word_ok_direct: a run status ok renders the localized word directly', () => {
    const enTree = JSON.stringify(pageOf(okJobSnapshot, (key) => en[key] ?? key))
    expect(enTree).toContain('OK')
    const zhTree = JSON.stringify(pageOf(okJobSnapshot, (key) => zh[key] ?? key))
    expect(zhTree).toContain('正常')
  })

  it('keeps the generic missing-key fallback (English, then the key) — never deleted', () => {
    const fallback = (key: string): string => (zh as Record<string, string>)[key] ?? en[key] ?? key
    expect(fallback('state.ok')).toBe('正常')
    expect(fallback('state.no-such-word')).toBe('state.no-such-word')
    const missingRow: UiSnapshot = { ...okJobSnapshot, fleet: { health: [], jobs: [{ ...okJobSnapshot.fleet.jobs[0]!, lastStatus: 'mystery' }] } }
    expect(JSON.stringify(pageOf(missingRow, fallback))).toContain('state.mystery')
  })
})
