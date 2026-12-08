import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHANGE_LEVELS } from '../contracts/events.ts'
import { CHANGE_LEVELS as GENERATED_LEVELS } from '../packages/agent-cron-dashboard/src/generated/change-levels.ts'
import { SNAPSHOT_PATH } from '../packages/agent-cron-dashboard/src/ui/p7-routes.ts'
import { PAGE_CAPS, PAGE_EVENT_LIMIT } from '../packages/agent-cron-dashboard/src/ui/data.ts'

const ROOT = resolve(import.meta.dirname, '..')
const CLIENT_DIR = resolve(ROOT, 'packages/agent-cron-dashboard/client')
const clientFiles = readdirSync(CLIENT_DIR).filter((name) => name.endsWith('.ts'))
const importsOf = (source: string): string[] =>
  [...source.matchAll(/^import(?: type)?[^'"]*from\s+'([^']+)'/gm)].map((match) => match[1] ?? '')

const ALLOWED = ['./', '../src/ui/data.ts', '../src/ui/formats.ts']

describe('the client import surface', () => {
  it('only imports its own directory and the two isomorphic helpers', () => {
    for (const file of clientFiles) {
      for (const specifier of importsOf(readFileSync(resolve(CLIENT_DIR, file), 'utf8'))) {
        const allowed = ALLOWED.some((prefix) => (prefix === './' ? specifier.startsWith('./') : specifier === prefix))
        expect({ file, specifier, allowed }).toEqual({ file, specifier, allowed: true })
      }
    }
  })

  it('never imports node:, the harness packages or the contracts', () => {
    for (const file of clientFiles) {
      const source = readFileSync(resolve(CLIENT_DIR, file), 'utf8')
      expect({ file, node: /from 'node:/.test(source) }).toEqual({ file, node: false })
      expect({ file, harness: /from '@deepseek-ai\//.test(source) }).toEqual({ file, harness: false })
      expect({ file, contracts: /from '..\/..\/..\/contracts/.test(source) }).toEqual({ file, contracts: false })
    }
  })

  it('keeps the generated copies import-free', () => {
    for (const name of ['change-levels.ts', 'records-types.ts']) {
      const source = readFileSync(resolve(ROOT, `packages/agent-cron-dashboard/src/generated/${name}`), 'utf8')
      expect(source.match(/^import/m)).toBeNull()
    }
  })

  it('generates the same 22 change kinds as the contract table', () => {
    expect(Object.keys(GENERATED_LEVELS)).toEqual(Object.keys(CHANGE_LEVELS))
    expect(Object.keys(GENERATED_LEVELS)).toHaveLength(22)
  })
})

describe('the registration keys', () => {
  const source = readFileSync(resolve(CLIENT_DIR, 'index.ts'), 'utf8')

  it('registers main and sidebar under the same id, and that id is workbench', () => {
    expect(/SLOT_KEY = 'workbench'/.test(source)).toBe(true)
    expect(/name: 'main', key: SLOT_KEY/.test(source)).toBe(true)
    expect(/name: 'sidebar\.panellist', id: SLOT_KEY, order: 40/.test(source)).toBe(true)
  })

  it('fetches the snapshot from the route path the host registers', () => {
    expect(new RegExp(`SNAPSHOT_FETCH_PATH = '${SNAPSHOT_PATH}'`).test(source)).toBe(true)
    expect(SNAPSHOT_PATH).toBe('/workbench/ui-snapshot.json')
  })

  it('keeps the page caps equal to the route constants', () => {
    expect(PAGE_CAPS.pr).toBe(500)
    expect(PAGE_EVENT_LIMIT).toBe(2000)
  })
})
