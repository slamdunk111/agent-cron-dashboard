/**
 * Generated copy of the `CHANGE_LEVELS` literal table (P7b D7).
 *
 * GENERATED COPY: the source of truth is `contracts/events.ts` in the release
 * repository; `pnpm sync:contracts` extracts the table so the page half needs
 * no import. Do not edit.
 */
export const CHANGE_LEVELS = Object.freeze({
  // First observation is digest material only; the engine never notifies for it.
  'pr-seeded': 'medium',
  'issue-seeded': 'medium',
  'pr-ci-failed': 'high',
  'pr-review-changes-requested': 'high',
  'pr-conflicting': 'high',
  'pr-merged': 'high',
  'pr-closed': 'high',
  'pr-review-comment': 'medium',
  'pr-draft-ready': 'medium',
  'pr-ci-green': 'medium',
  'issue-closed': 'medium',
  'issue-reopened': 'medium',
  'issue-labeled': 'medium',
  'issue-assigned': 'medium',
  'issue-comment': 'medium',
  'run-failed': 'high',
  'run-recovered': 'medium',
  'source-health-down': 'high',
  'source-health-recovered': 'medium',
  'error-record-opened': 'high',
  'error-record-reopened': 'high',
  'error-record-verified': 'medium',
} as const)
