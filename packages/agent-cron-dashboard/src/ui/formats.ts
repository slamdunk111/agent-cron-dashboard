/**
 * Formatting helpers of the workbench page (P7b): ISO instants, row labels and
 * badge tones. No host import, no locale dependency — the returned strings are
 * either plain data or locale keys the page resolves through its dictionary.
 */

/** Format an ISO instant as `YYYY-MM-DD HH:MM` (UTC offset is kept in the source). */
export function formatTime(iso: string | null): string {
  if (iso === null || iso.length < 16) return '—'
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`
}

/** `owner/repo#number` for a row that carries its repo as one segment. */
export function repoLabel(repo: string, number: number): string {
  return `${repo}#${String(number)}`
}

/** A short platform badge label. */
export function platformLabel(platform: string): string {
  return platform === 'github' ? 'GH' : platform === 'gitcode' ? 'GC' : platform.slice(0, 2).toUpperCase()
}

/** Green-streak copy (`n` consecutive green runs). */
export function streakLabel(streak: number): string {
  return `${String(streak)}×`
}

/** Join a list for one table cell, bounded so a long label list cannot blow the row. */
export function summarizeList(values: readonly string[], limit = 3): string {
  if (values.length === 0) return '—'
  const head = values.slice(0, limit).join(', ')
  return values.length > limit ? `${head} +${String(values.length - limit)}` : head
}

/** Badge tone bucket for a record/job/health state. */
export function badgeTone(state: string): 'ok' | 'warn' | 'bad' | 'muted' {
  if (state === 'verified-resolved' || state === 'up' || state === 'success' || state === 'fix-applied') return 'ok'
  if (state === 'open' || state === 'reopened' || state === 'failed' || state === 'down') return 'bad'
  if (state === 'analyzed' || state === 'pending' || state === 'running') return 'warn'
  return 'muted'
}

/** The locale key for a ledger state, falling back to the raw value. */
export function stateKey(state: string): string {
  return `state.${state}`
}

/** The locale key for an analysis state. */
export function analysisKey(state: string): string {
  return `analysis.${state}`
}
