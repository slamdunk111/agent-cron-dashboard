# agent-cron-dashboard

A [dsh](https://github.com/deepseek-ai/deepseek-harness) (DeepSeek Harness) personal workbench plugin: community PR/issue watch plus cron fleet monitoring, with error analysis and resolution tracking, and a web workbench page.

Version `0.2.1` (MIT, Copyright (c) 2026 nawenyu). Monorepo with two packages: `packages/agent-cron-dashboard` (main bundle) and `packages/dsh-forge-gitcode` (GitCode forge provider).

## Prerequisites

- **Node.js 22** (`node -v` must be >= 22).
- **The dsh platform**: `npm i -g @deepseek-ai/dsh`. This repo pins `engines.dsh` to `>=0.2.2-rc.1 <0.3`; the measured install used `0.2.2-rc.5`.
- **pnpm on PATH**: `npm i -g pnpm`. `dsh plugin` forwards its arguments to the pnpm inside the profile directory and fails with `pnpm was not found` without it.
- Only if you want to **monitor other machines**: passwordless ssh to that host, and `python3` on it (the probe uses the standard library only).

## Install (pick one of three)

**A. From npm (0.2.1 ships prebuilt JS; no local build needed)**

```bash
npm i -g @deepseek-ai/dsh pnpm
dsh plugin --profile <your-profile> add agent-cron-dashboard
dsh plugin --profile <your-profile> add dsh-forge-gitcode
dsh --profile <your-profile> --dump-config     # the workbench / forge-gitcode rows mean it is in seat
```

**B. From a tarball (offline, or before the package is on the registry)**

```bash
dsh plugin --profile <your-profile> add ./agent-cron-dashboard-0.2.1.tgz
dsh plugin --profile <your-profile> add ./dsh-forge-gitcode-0.2.1.tgz
```

**C. From the source repo**

```bash
corepack pnpm install && pnpm build        # builds build/packages/<name>
dsh plugin --profile <your-profile> add build/packages/agent-cron-dashboard
dsh plugin --profile <your-profile> add build/packages/dsh-forge-gitcode
```

Mounted is not the same as collecting: `identities` / `watch.repos` / `fleet` all default to empty, so no polling starts (the boot log says `p2 idle: identities[] or watch.repos[] is empty`). **Fill the config before you expect data.** The shape is in `config.schema.json` inside the package (same file as `contracts/config.schema.json` in the repo).

A minimal working config (written into the profile's `cordis.patch.yml`):

```yaml
- id: workbench
  config:
    identities:
      - platform: github
        username: your-github-login
        tokenEnv: GITHUB_TOKEN          # env var NAME only; a literal token is rejected
    watch:
      repos:
        - https://github.com/you/your-repo
    withFleet: true
    fleet:
      - id: my-host
        kind: agent-status-ssh
        ssh:
          host: my-host                  # an ~/.ssh/config alias is fine
```

## Release form

| Artifact | Form | State |
|---|---|---|
| npm tarball | `main: ./index.js` (esbuild output, ships `assets/`, `config.schema.json`, `LICENSE`) | Loads in dsh directly (measured in a fresh container on 0.2.1: install, both rows in seat, `p5 ready: 1 fleet source(s)`) |
| install bundle | `build/packages/<name>` (`main: ./index.js`) | `install_bundle` activates it (measured in the G1 E2E run) |

The npm package is produced by `node scripts/pack-npm.mjs` (`--pack` / `--publish`) from `build/`, i.e. the same esbuild output the `install_bundle` path uses, so the two forms cannot drift.

## The two packages

| Package | Role | State |
|---|---|---|
| `packages/agent-cron-dashboard` | Main bundle: host services (config validation, storage domains, watch, analysis, notify) + web workbench page + agent tools | P0–P7 complete; P8 release surface in progress |
| `packages/dsh-forge-gitcode` | GitCode (api/v5) provider for `dsh-experimental-forge`: PR/MR status, checks, mergeability | Feature-complete; limits in the package README |

Market index: `market/index.json` (format 1, `source=git` pointing at the package directory in this repo); validated by `node scripts/p8-market-index-check.mjs`.

## Features

- **Community watch**: poll "my issues" on GitHub (`search/issues`) and GitCode (`/user/issues`); snapshots only on changed fields; PR watch and seed digests.
- **Fleet watch**: multi-source (SSH / local sqlite / jiuwenswarm) cron job status, failure fingerprints, grades, resolver suggestions (returns `workbench_resolve` call text only; the page never writes).
- **Error pipeline**: path-safe event keys, analysis records and resolution ledgers (six keys, no samples).
- **Web workbench page**: fleet board (same-page light/dark check), issue/PR tables, digests.
- **Notify**: `workbench-notify` skill.
- **Known limits**: `.omo/evidence/p8-master/p8-known-limits.md`.

## Development

```bash
corepack pnpm install
pnpm test          # vitest, full suite (648+ cases)
pnpm typecheck     # tsc --noEmit
pnpm build         # TS -> build/packages/<name>/
pnpm sync:contracts
node scripts/probe-domains.mjs
bash scripts/smoke-p0.sh
```

## Layout

```
contracts/   frozen contracts (fleet-source / events / records / forge-provider + config.schema.json + adr/)
fixtures/    real samples and test corpora
market/      plugin market index (format 1)
scripts/     build / sync / probe / gate
packages/    the two release packages (TypeScript sources; pnpm build emits plain JS)
test/        vitest cases
```

Design and plan documents are outside this repository (`../docs/设计方案.md`, `../plan-of-plans/母纲.md`, `../docs/handoff/`, resolved against the monorepo parent).
