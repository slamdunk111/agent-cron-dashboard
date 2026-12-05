/**
 * Event-key codec for `workbench_events` (P6, widened in P8).
 *
 * The documented shape is `<at>|<subjectKey>|<kind>|<n>` (P4/P5 use it verbatim
 * in their in-memory fixtures). The JSON per-record layout of this domain only
 * accepts `[a-zA-Z0-9_-]+` (measured: `dsh-storage-json` `assertSafeKey` rejects
 * `|`, `/` and `:`; `/` is even its layout path separator), so the written key
 * is the **encoded** form.
 *
 * Current form (`k2` version prefix, P8):
 *
 *   `k2<instant>W<subject>V<kind>X<n>`
 *
 * Each segment reserves its own character set and escapes everything else as
 * `<prefix letter><4 uppercase hex digits>` (UTF-16 code unit). The reserve sets
 * are disjoint from the three markers and from the per-segment prefix letters:
 *
 * | segment | reserved literally | escape prefix |
 * |---|---|---|
 * | instant | `[0-9TZ-]` | `c` |
 * | subject | `[a-zA-Z0-9_-]` minus `S`/`W`/`V`/`X` | `S` |
 * | kind | `[a-zA-Z0-9-]` minus `K`/`W`/`V`/`X` | `K` |
 *
 * `W` = 0x57, `V` = 0x56, `X` = 0x58 are the segment markers; the counter is
 * digits after the final marker. Because the markers and the prefix letters can
 * never occur literally inside their segment, decoding is unambiguous and the
 * codec is reversible for every character (`|`, `/`, `:`, space, `.`, …).
 *
 * Legacy form (written by the 8aec5ef baseline, still decoded): no version
 * prefix, starts with an ISO digit, and uses the per-segment letter bands in
 * `LEGACY_ESCAPE_TABLES` (`:` → `c`, `+` → `d`, `.` → `D`, `-` → `F`; `/` → `S`,
 * `.` → `T`, `-` → `U`; `-` → `M`). `decodeEventKey` dispatches on the `k2`
 * prefix, so old and new keys never cross-decode.
 */

/** Markers: instant join, subject join, kind join. */
const MARKER = { instant: 'W', subject: 'V', kind: 'X' } as const

/** Version prefix of the current key form (the first char of a legacy key is a digit). */
const VERSION = 'k2'

/** One segment's literal reserve set and its escape prefix letter. */
export interface SegmentTable {
  readonly prefix: string
  readonly reserve: string
}

/** Current escape design per segment: what stays literal and which prefix starts an escape. */
export const ESCAPE_TABLES = {
  instant: { prefix: 'c', reserve: '0123456789TZ-' },
  subject: { prefix: 'S', reserve: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRTUYZ0123456789_-' },
  kind: { prefix: 'K', reserve: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJLMNOPQRSTUYZ0123456789-' },
} as const satisfies Record<string, SegmentTable>

/** Escape maps of the 8aec5ef baseline form, kept so the legacy keys still decode. */
export const LEGACY_ESCAPE_TABLES = {
  instant: { ':': 'c', '+': 'd', '.': 'D', '-': 'F' },
  subject: { '/': 'S', '.': 'T', '-': 'U' },
  kind: { '-': 'M' },
} as const satisfies Record<string, Record<string, string>>

/** The four segments a stored key carries. */
export interface EventKeyParts {
  readonly at: string
  readonly subjectKey: string
  readonly kind: string
  readonly index: number
}

/** Uppercase four-digit hex of one UTF-16 code unit. */
function hexOf(unit: number): string {
  return unit.toString(16).toUpperCase().padStart(4, '0')
}

/** Encode one segment: reserved characters stay, everything else becomes `<prefix><hex>`. */
function encodeSegment(value: string, table: SegmentTable): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const char = value.charAt(i)
    out += table.reserve.includes(char) ? char : `${table.prefix}${hexOf(value.charCodeAt(i))}`
  }
  return out
}

/** Decode one current segment; null on a truncated or non-hex escape. */
function decodeSegment(value: string, table: SegmentTable): string | null {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const char = value.charAt(i)
    if (char !== table.prefix) {
      out += char
      continue
    }
    const chunk = value.slice(i + 1, i + 5)
    if (!/^[0-9A-F]{4}$/.test(chunk)) return null
    out += String.fromCharCode(Number.parseInt(chunk, 16))
    i += 4
  }
  return out
}

/** Apply one legacy escape map character by character. */
function escapeWith(value: string, map: Record<string, string>): string {
  let out = ''
  for (const char of value) out += map[char] ?? char
  return out
}

/** Invert one legacy escape map; a letter outside the targets is left as it is. */
function unescapeWith(value: string, map: Record<string, string>): string {
  const inverse = new Map(Object.entries(map).map(([from, to]) => [to, from]))
  let out = ''
  for (const char of value) out += inverse.get(char) ?? char
  return out
}

/**
 * Build the stored key for one event (current `k2` form).
 * @param at - ISO 8601 instant (the first documented segment).
 * @param subjectKey - storage key of the subject (`error/<recordId>`).
 * @param kind - change kind (the fleet catalog).
 * @param index - monotone counter (the fourth documented segment).
 */
export function eventKeyOf(at: string, subjectKey: string, kind: string, index: number): string {
  return `${VERSION}${encodeSegment(at, ESCAPE_TABLES.instant)}${MARKER.instant}${encodeSegment(subjectKey, ESCAPE_TABLES.subject)}${MARKER.subject}${encodeSegment(kind, ESCAPE_TABLES.kind)}${MARKER.kind}${String(index)}`
}

/** Decode a current (`k2`) key body (the version prefix already stripped). */
function decodeCurrent(body: string): EventKeyParts | null {
  const cutInstant = body.indexOf(MARKER.instant)
  const cutSubject = body.indexOf(MARKER.subject, cutInstant + 1)
  const cutKind = body.indexOf(MARKER.kind, cutSubject + 1)
  if (cutInstant <= 0 || cutSubject <= cutInstant || cutKind <= cutSubject) return null
  const indexText = body.slice(cutKind + 1)
  if (!/^[0-9]+$/.test(indexText)) return null
  const index = Number(indexText)
  if (!Number.isInteger(index) || index <= 0) return null
  const at = decodeSegment(body.slice(0, cutInstant), ESCAPE_TABLES.instant)
  const subjectKey = decodeSegment(body.slice(cutInstant + 1, cutSubject), ESCAPE_TABLES.subject)
  const kind = decodeSegment(body.slice(cutSubject + 1, cutKind), ESCAPE_TABLES.kind)
  if (at === null || subjectKey === null || kind === null) return null
  return { at, subjectKey, kind, index }
}

/** Decode a legacy key (the 8aec5ef baseline form, no `k2` prefix). */
function decodeLegacy(key: string): EventKeyParts | null {
  const cutInstant = key.indexOf(MARKER.instant)
  const cutSubject = key.indexOf(MARKER.subject, cutInstant + 1)
  const cutKind = key.indexOf(MARKER.kind, cutSubject + 1)
  if (cutInstant <= 0 || cutSubject <= cutInstant || cutKind <= cutSubject) return null
  const index = Number(key.slice(cutKind + 1))
  if (!Number.isInteger(index) || index <= 0) return null
  return {
    at: unescapeWith(key.slice(0, cutInstant), LEGACY_ESCAPE_TABLES.instant),
    subjectKey: unescapeWith(key.slice(cutInstant + 1, cutSubject), LEGACY_ESCAPE_TABLES.subject),
    kind: unescapeWith(key.slice(cutSubject + 1, cutKind), LEGACY_ESCAPE_TABLES.kind),
    index,
  }
}

/**
 * Split a stored key back into its four segments.
 * @param key - the stored key (current `k2` form or the legacy form).
 * @returns the segments, or null for any key that this codec did not write.
 */
export function decodeEventKey(key: string): EventKeyParts | null {
  return key.startsWith(VERSION) ? decodeCurrent(key.slice(VERSION.length)) : decodeLegacy(key)
}

/**
 * Build the legacy stored key for one event (the 8aec5ef baseline form).
 * Exposed so the compatibility fixture can be re-encoded with the old tables.
 * @param at - ISO 8601 instant.
 * @param subjectKey - storage key of the subject.
 * @param kind - change kind.
 * @param index - monotone counter.
 */
export function legacyEventKeyOf(at: string, subjectKey: string, kind: string, index: number): string {
  return `${escapeWith(at, LEGACY_ESCAPE_TABLES.instant)}${MARKER.instant}${escapeWith(subjectKey, LEGACY_ESCAPE_TABLES.subject)}${MARKER.subject}${escapeWith(kind, LEGACY_ESCAPE_TABLES.kind)}${MARKER.kind}${String(index)}`
}
