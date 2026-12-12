/** Types for scripts/pack-npm.mjs. */
export declare function publishManifest(
  source: Record<string, unknown>,
  bundleManifest: Record<string, unknown>,
  files: readonly string[],
): Record<string, unknown>

export declare const REGISTRY: string

export declare function publishArgs(registry?: string): string[]

export declare function publishBlocker(input: {
  whoami?: string | null
  alreadyPublished?: readonly string[]
  registry?: string
}): string | null
