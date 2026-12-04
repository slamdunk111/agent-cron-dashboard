/**
 * Client half of the `agent-cron-dashboard` bundle (P7b workbench page).
 *
 * Registered through the loader the host provides
 * (`window.__ModuleLoader__.load({id, factory})`); `require('react')` runs
 * inside the factory because the browser ESM module has no top-level `require`.
 * `apply` registers two slots (main + sidebar), the locale dictionary and no
 * timer; the page's 30s refresh lives in its own `useEffect`.
 */
import { createGlyph } from './glyph.ts'
import { en, zh } from './messages.ts'
import { createPage, type PageDeps } from './page.ts'
import type { UiSnapshot } from '../src/ui/data.ts'

declare global {
  interface Window {
    __ModuleLoader__: {
      load(module: { id: string; factory(require: (id: string) => unknown): unknown }): void
    }
  }
}

/** The locale namespace this bundle owns. */
export const NS = 'workbench'
/** The one data source of the page (mirrors `SNAPSHOT_PATH`; asserted in tests). */
export const SNAPSHOT_FETCH_PATH = '/workbench/ui-snapshot.json'

/** The slot ids this bundle registers (asserted equal by `test/ui-imports.test.ts`). */
export const SLOT_KEY = 'workbench'

/** The React surface the factory hands to the page/glyph factories. */
type ReactTable = PageDeps['React'] & { createElement: PageDeps['React']['createElement'] }

window.__ModuleLoader__.load({
  id: 'agent-cron-dashboard',
  factory(require) {
    const React = require('react') as ReactTable
    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx: {
        slots: { inject(owner: string, register: () => unknown): () => void; register(options: Record<string, unknown>, component: unknown): () => void }
        locale: { register(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): () => void; resolveText?(text: Record<string, string>): string }
        layout: { selectPanel(id: string): void }
        effect(run: () => unknown, label?: string): () => void
      }): void {
        const translate = (key: string): string => {
          const zhValue = zh[key]
          const enValue = en[key] ?? key
          const text = { zh: zhValue ?? enValue, en: enValue }
          return typeof ctx.locale.resolveText === 'function' ? ctx.locale.resolveText(text) : enValue
        }
        const fetchSnapshot = async (): Promise<UiSnapshot> => {
          const response = await fetch(SNAPSHOT_FETCH_PATH, { cache: 'no-store' })
          if (response.status !== 200) throw new Error(`snapshot status ${String(response.status)}`)
          return (await response.json()) as UiSnapshot
        }
        const page = createPage({ React, fetchSnapshot, translate })
        const label = translate('title')
        const glyph = createGlyph(React, () => ctx.layout.selectPanel(SLOT_KEY), label)
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: SLOT_KEY }, page)), 'workbench:main')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: SLOT_KEY, order: 40, label }, glyph)), 'workbench:glyph')
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workbench:locale')
      },
    }
  },
})
