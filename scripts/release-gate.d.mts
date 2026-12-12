export declare const REQUIRED_INSTALL: string[]
export declare const REQUIRED_DUMP: string[]
export declare const REQUIRED_BOOT: string[]
export declare const FORBIDDEN: string[]
export declare const REQUIRED_MAC: string[]

export declare function judgeGate(captured: { installLog: string; dumpConfig: string; bootLog: string }): {
  ok: boolean
  problems: string[]
}

export declare function judgeMacLeg(captured: { log: string }): { ok: boolean; problems: string[] }

export declare function runMacLeg(options: {
  host: string
  extraArgs: string[]
  tarballDir: string
  log: (line: string) => void
  bootSeconds?: number
}): string

export declare function toolsetFor(entry: string): string[]

export declare function packDir(dir: string): string

export declare function runGate(options?: {
  dirs?: string[]
  host?: string
  image?: string
  keep?: boolean
  bootSeconds?: number
  log?: (line: string) => void
  macHost?: string
  requireMac?: boolean
  macBootSeconds?: number
}): { ok: boolean; problems: string[]; installLog: string; dumpConfig: string; bootLog: string; macLog?: string }
