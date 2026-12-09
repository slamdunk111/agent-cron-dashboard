/**
 * Formatting helpers of the workbench page (P7b): ISO instants, row labels and
 * badge tones. No host import, no locale dependency — the returned strings are
 * either plain data or locale keys the page resolves through its dictionary.
 *
 * Every instant is rendered in **Asia/Shanghai (UTC+8)** no matter what the
 * viewing machine's own clock is set to: the board is read from a MacBook that
 * may sit in another zone, and "最近运行" must not slide by eight hours.
 */

/** Fixed offset of the board's display zone (Beijing, UTC+8, no DST). */
const DISPLAY_OFFSET_MINUTES = 8 * 60

/** Shift an epoch instant into the display zone and read its UTC parts. */
function partsOf(ms: number): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const shifted = new Date(ms + DISPLAY_OFFSET_MINUTES * 60_000)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  }
}

/** `YYYY-MM-DD HH:MM` in Beijing time; `—` for a null instant. */
export function formatTime(iso: string | null): string {
  if (iso === null || iso === '' || iso.length < 16) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso.slice(0, 16)
  const at = partsOf(ms)
  return `${String(at.year)}-${String(at.month).padStart(2, '0')}-${String(at.day).padStart(2, '0')} ${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}`
}

/** `HH:MM:SS` in Beijing time (page-level "this snapshot was pulled at" mark). */
export function formatClock(iso: string | null): string {
  if (iso === null || iso === '') return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso.slice(11, 19)
  const at = partsOf(ms)
  return `${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}:${String(at.second).padStart(2, '0')}`
}

/** How long ago, in Beijing-referenced wall time ("3 分钟前"). */
export function formatAgo(iso: string | null, now: number = Date.now()): string {
  if (iso === null || iso === '') return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  const minutes = Math.max(0, Math.round((now - ms) / 60_000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${String(minutes)} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${String(hours)} 小时前`
  return `${String(Math.round(hours / 24))} 天前`
}

/** `owner/repo#number` for a row that carries its repo as one segment. */
export function repoLabel(repo: string, number: number): string {
  return `${repo}#${String(number)}`
}

/** The web address of one change request / issue (used to make the cell a link). */
export function rowUrl(platform: string, repo: string, number: number, kind: 'pull' | 'issue'): string {
  const host = platform === 'gitcode' ? 'https://gitcode.com' : 'https://github.com'
  const tail = kind === 'pull' ? 'pull' : 'issues'
  return `${host}/${repo}/${tail}/${String(number)}`
}

/** A short platform badge label. */
export function platformLabel(platform: string): string {
  return platform === 'github' ? 'GH' : platform === 'gitcode' ? 'GC' : platform.slice(0, 2).toUpperCase()
}

/** Green-streak copy in words: `连续 7 次成功`. */
export function streakLabel(streak: number): string {
  if (streak <= 0) return '无连续成功'
  return `连续 ${String(streak)} 次成功`
}

/**
 * Translate a cron expression (or a hermes `display` string) into one Chinese
 * sentence a human can read: `15 8,14 * * *` → 每天 08:15、14:15,
 * `30 9 * * 1` → 每周一 09:30, `every 60m` → 每 60 分钟. Anything it cannot parse
 * is echoed unchanged, so the reader is never lied to.
 * @param expr - cron text as reported by the source (`schedule.display`/`expr`).
 * @returns human copy, or `null` when the source declared no schedule at all.
 */
export function scheduleText(expr: string | null): string | null {
  if (expr === null) return null
  const text = expr.trim()
  if (text === '') return null
  const every = /^every\s+(\d+)\s*m(in(ute)?s?)?$/i.exec(text)
  if (every !== null) return `每 ${every[1] ?? ''} 分钟`
  const fields = text.split(/\s+/)
  if (fields.length !== 5) return text
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [string, string, string, string, string]
  if (month !== '*') return text
  const numbers = (field: string): number[] | null => {
    const parts = field.split(',')
    const out: number[] = []
    for (const part of parts) {
      if (!/^\d+$/.test(part)) return null
      out.push(Number(part))
    }
    return out
  }
  const pad = (value: number): string => String(value).padStart(2, '0')
  // Minutes: `*`, `*/n`, one number or a list.
  const stepMinute = /^\*\/(\d+)$/.exec(minute)
  if (stepMinute !== null && dayOfMonth === '*' && dayOfWeek === '*') {
    const every = `每 ${stepMinute[1] ?? ''} 分钟`
    if (hour === '*') return every
    const range = /^(\d+)-(\d+)$/.exec(hour)
    if (range !== null) return `${every}（${pad(Number(range[1]))}–${pad(Number(range[2]))} 点）`
    return every
  }
  const minuteList = minute === '*' ? null : numbers(minute)
  if (minute !== '*' && minuteList === null) return text
  if (hour !== '*') {
    const hours = /^(\d+)-(\d+)$/.exec(hour)
    const hourList = hours === null ? numbers(hour) : null
    const hm = /^\*\/(\d+)$/.exec(hour)
    if (hours !== null) {
      const mm = (minuteList ?? [0]).map(pad).join('、')
      return `每天 ${pad(Number(hours[1]))}–${pad(Number(hours[2]))} 点每小时第 ${mm} 分`
    }
    if (hm !== null) return `每 ${hm[1] ?? ''} 小时（第 ${(minuteList ?? [0]).map(pad).join('、')} 分）`
    if (hourList === null) return text
    if (minuteList === null) return `每天 ${hourList.map(pad).join('、')} 点每分钟`
    const times: string[] = []
    for (const h of hourList) for (const m of minuteList) times.push(`${pad(h)}:${pad(m)}`)
    return `${dayPrefix(dayOfMonth, dayOfWeek)} ${times.join('、')}`
  }
  const mm = (minuteList ?? [0]).map(pad).join('、')
  return `${dayPrefix(dayOfMonth, dayOfWeek)} 每小时第 ${mm} 分`
}

/** 每天 / 每周X / 每月N日 — the day half of a cron sentence. */
function dayPrefix(dayOfMonth: string, dayOfWeek: string): string {
  if (dayOfWeek !== '*') {
    const names = ['日', '一', '二', '三', '四', '五', '六']
    const days = dayOfWeek.split(',').map((part) => (/^\d+$/.test(part) ? Number(part) % 7 : NaN))
    if (days.every((day) => Number.isFinite(day))) return `每周${days.map((day) => names[day] ?? '').join('、')}`
    return '每天'
  }
  if (dayOfMonth !== '*') {
    const days = dayOfMonth.split(',').map((part) => (/^\d+$/.test(part) ? Number(part) : NaN))
    if (days.every((day) => Number.isFinite(day))) return `每月 ${days.join('、')} 日`
  }
  return '每天'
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

/**
 * The one word a PR shows for its lifecycle. `open` is **待合入** (it was
 * submitted and waits for the merge), a draft is **草稿中** — the two used to
 * share one misleading word ("待修").
 * @returns a locale key the page resolves.
 */
export function prStateKey(state: string, draft: boolean): string {
  if (state === 'open') return draft ? 'pr.stateDraft' : 'pr.statePendingMerge'
  return stateKey(state)
}

/**
 * The CI cell: never "platform does not provide" — either a configured CI said
 * something, or nothing is configured for that repo (and the legend says how to
 * configure it).
 * @returns a locale key the page resolves.
 */
export function ciKey(rollup: string, mode: string): string {
  if (mode === 'none') return 'ci.unconfigured'
  if (mode === 'no-endpoint') return 'ci.noEndpoint'
  if (rollup === 'none') return 'ci.notRun'
  if (rollup === 'pending') return 'ci.pending'
  if (rollup === 'success') return 'ci.success'
  if (rollup === 'failure') return 'ci.failure'
  return `state.${rollup}`
}
