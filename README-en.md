# agent-cron-dashboard

A [dsh](https://github.com/deepseek-ai/deepseek-harness) (DeepSeek Harness) personal workbench plugin: community PR/issue watch plus cron fleet monitoring, with error analysis and resolution tracking, and a web workbench page.

Version `0.1.0` (MIT, Copyright (c) 2026 nawenyu). Monorepo with two packages: `packages/agent-cron-dashboard` (main bundle) and `packages/dsh-forge-gitcode` (GitCode forge provider).

## Quick start (install and activate)

```bash
corepack pnpm install && pnpm build        # builds build/packages/<name>; the dsh loader loads plain JS only
dsh plugin --profile <your-profile> add build/packages/agent-cron-dashboard
dsh plugin --profile <your-profile> add build/packages/dsh-forge-gitcode
dsh --profile <your-profile> --dump-config  # confirm the workbench / forge-gitcode rows are present
```

After these three steps the host web page shows a "Workbench" entry in the sidebar. The **install form in seat is the `build/packages` bundle** (see below).

## Release form (current; owner decision D-06 pending)

| Artifact | Form | State |
|---|---|---|
| npm tarball | `main: ./src/index.ts` (TypeScript source) | npm can install it, but Node 22 refuses to strip types under `node_modules`: `import()` fails with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`; the main package also lacks `contracts/events.ts`. **Not consumable today** |
| install bundle | `build/packages/<name>` (`main: ./index.js`, relative imports inlined) | `install_bundle` activates it (measured in the G1 E2E run) |

The two artifacts are not interchangeable. Full measurements (commands, rc, raw error text) live in `.omo/evidence/p8-master/p8-repo-form-factor.md`.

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
