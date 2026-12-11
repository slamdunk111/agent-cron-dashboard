import { describe, expect, it } from 'vitest'
import { makeGitCodeWatchSource } from '../packages/agent-cron-dashboard/src/community/gitcode-watch.ts'

/**
 * This helper used to default `profileRoot` to one person's profile directory
 * (`~/.dsh/profiles/dsh-workbench-dev`). Either the caller knows where the dsh
 * runtime lives or the call is a bug — guessing only worked on the machine that
 * wrote it.
 */
describe('makeGitCodeWatchSource needs a profile root', () => {
  it('refuses an empty profile root', async () => {
    await expect(makeGitCodeWatchSource({ profileRoot: '   ' })).rejects.toThrow(/profileRoot is required/)
  })

  it('refuses a missing profile root', async () => {
    await expect(makeGitCodeWatchSource({} as unknown as { profileRoot: string })).rejects.toThrow(/profileRoot is required/)
  })

  it('does not carry a personal profile name in its default path', async () => {
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../packages/agent-cron-dashboard/src/community/gitcode-watch.ts', import.meta.url), 'utf8'))
    expect(source).not.toContain('dsh-workbench-dev')
  })
})
