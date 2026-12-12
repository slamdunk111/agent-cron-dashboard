/** Types for scripts/bootstrap.mjs (the script is plain ESM, no build step). */
export declare const MIN_NODE_MAJOR: number
export declare const DSH_PACKAGE: string
export declare const DSH_RANGE: string
export declare const PACKAGES: readonly string[]

export type Source = { kind: 'npm' } | { kind: 'tarball'; path: string } | { kind: 'dir'; path: string }

export interface Step {
  readonly id: string
  readonly needs: string
  readonly run: readonly [string, readonly string[]] | null
  readonly note: string
}

export declare function planSteps(input: { nodeMajor: number; hasPnpm: boolean; hasDsh: boolean; source: Source; pnpmMajor?: number }): Step[]
export declare function pluginAddArgs(source: Source, name: string, available?: readonly string[]): string[]
export declare function tarballFor(dir: string, name: string, available: readonly string[]): string
export declare function renderProfilePatch(input?: { login?: string; repo?: string; withFleet?: boolean }): string
export declare function uninstallHint(input: { profile: string; pinnedBin?: string }): string
export declare function parseSource(spec: string): Source
export declare function parseArgs(argv: string[]): {
  profile: string
  source: string
  sourceSpec: Source
  demo: boolean
  dryRun: boolean
  patch: string
  yes: boolean
  help?: boolean
}
