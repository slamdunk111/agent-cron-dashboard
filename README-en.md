# agent-cron-dashboard

A [dsh](https://github.com/deepseek-ai/deepseek-harness) (DeepSeek Harness) personal workbench plugin: community PR/issue watch plus cron fleet monitoring, with error analysis and resolution tracking, and a web workbench page.

Version `0.2.1` (MIT, Copyright (c) 2026 nawenyu). Monorepo with two packages: `packages/agent-cron-dashboard` (main bundle) and `packages/dsh-forge-gitcode` (GitCode forge provider).

## Prerequisites

- **Node.js 22** (`node -v` must be >= 22).
- **The dsh platform**: `npm i -g @deepseek-ai/dsh`. This repo pins `engines.dsh` to `>=0.2.2-rc.1 <0.3`; the measured install used `0.2.2-rc.5`.
- **pnpm on PATH**: `npm i -g pnpm`. `dsh plugin` forwards its arguments to the pnpm inside the profile directory and fails with `pnpm was not found` without it.
- Only if you want to **monitor other machines**: passwordless ssh to that host, and `python3` on it (the probe uses the standard library only).
- For the **campaign view**, the host also has to run OMO Master Harness (or an orchestration skill writing the same layout), with the ledger and `.omo/` under its home directory. Skip this and the other four tabs still work.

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

## What to install, in what order

One command does it, but the order is the point:

```bash
node scripts/bootstrap.mjs --profile workbench --demo     # install, write a demo config, verify
node scripts/bootstrap.mjs --profile workbench --dry-run  # print the plan only
```

Seven steps, fixed order — skipping one fails at the first `dsh plugin add`, because that command just forwards to the pnpm inside the profile:

![install order](docs/img/install-flow.svg)

| Dependency | Provided by | If missing |
|---|---|---|
| Node.js >= 22 | the system | it installs but will not boot |
| pnpm | `npm i -g pnpm` | first `dsh plugin add` dies with `pnpm was not found` |
| `@deepseek-ai/dsh` (`>=0.2.2-rc.1 <0.3`) | `npm i -g @deepseek-ai/dsh` | `dsh: command not found` |
| `agent-cron-dashboard` | npm / tarball / local build | no "Workbench" entry in the sidebar |
| `dsh-forge-gitcode` | same | the GitCode column stays `down` |
| `python3` + passwordless ssh (monitored hosts, optional) | that host | its collab lanes stay empty, everything else works |
| `GITHUB_TOKEN` / `GITCODE_TOKEN` (optional) | environment | public repos still read anonymously; GitCode goes `down` |

Per-step checks and the "why is my board empty" table live in [`docs/install.md`](docs/install.md) (Chinese).

## Nothing on the page? Three kinds of data, three owners

The workbench has five tabs. Only the two community tabs are collected by this plugin. The other two read ledgers somebody else wrote, so with no ledger they stay empty.

| Tab | Where the data comes from | What you do |
|---|---|---|
| Community · PR / Community · Issue | the plugin polls GitHub / GitCode itself | set `identities` + `watch.repos`; a token helps |
| Inspect ops room / Inspect jobs | a task system already running on your machines; the plugin only reads | point `fleet[]` at at least one task source |
| Campaign | engineering traces on the target host (the master ledger, `.omo/`) | add an `agent-status-ssh` source, and make sure batches actually ran there |

### The cron tabs: no source, always empty

This plugin ships no scheduler and dispatches nothing. It reads the ledgers of task systems that already exist — four kinds:

| kind | Reads | Needs |
|---|---|---|
| `hermes-ssh` | a remote Hermes install: `~/.hermes/cron/jobs.json`, `~/.hermes/state.db`, `~/.hermes/logs/errors.log`; with `layout: executions`, `cron/executions.db` | Hermes installed there and jobs have actually run; passwordless ssh to it |
| `jiuwenswarm-local` | the local `agent/home/cron_jobs.json` and `agent/.checkpoint/cron_run_ledger.db` | jiuwenswarm installed on this host |
| `ssh-sqlite` | whatever sqlite tables you point it at; you write the SQL (one `SELECT` only) | you maintain those tables |
| `agent-status-ssh` | no jobs at all — it measures sessions, collab workers and the campaign view | pick this only if you want the campaign view |

With none of them wired, `withFleet: true` just adds `p5 ready: 0 fleet source(s)` to the boot log and both tabs stay empty. **That means not connected, not broken.**

When only `jobs.json` is readable, the detail tab shows job names and schedules but no history: run records and failure reasons need `state.db` (or `cron/executions.db` under the newer layout) and `errors.log`. Miss those and the cron tabs stay a bare job list.

Smallest Hermes wiring (into the profile's `cordis.patch.yml`):

```yaml
- id: workbench
  config:
    withFleet: true
    fleet:
      - id: task-host
        kind: hermes-ssh
        ssh:
          host: task-host            # an ~/.ssh/config alias
```

If Hermes is not in the default `~/.hermes` layout — installed under another user, or a newer version that keeps runs in `cron/executions.db` — override with `ssh.jobsJson` / `ssh.dbPath` / `ssh.errorsLog` / `layout`. Paths only, never credentials.

### Campaign view: it draws your process, not a built-in one

The **first requirement is OMO Master Harness running on the target host** (or an equivalent orchestration skill that writes the same files). Those six stages — plan, dual review, external review, implement, batch report, PR — are that harness's own discipline; the plugin only turns the traces it leaves on disk into a picture. It reads:

- `~/project/report/*主控台账*.md` — the only source of the six stages; the harness writes one per batch.
- `~/.omo/agent/projects/*/senpi-task/tasks/*.json` — dispatched worker tasks; the lead-to-worker edge is `parent_session_id`.
- `~/.omo/agent/rpc/shards/*.meta.json` — lead session shards; without them workers show up as orphans.
- `~/.omo/agent/sessions/*/*.jsonl` — where a session stopped, what it said last.
- `~/project/*/.omo/evidence/*/steps.json` — steps still running and their real elapsed time; when the ledger says nothing, this is what flags a batch as in flight.
- `python3` and passwordless ssh on that host — the probe runs remotely and only reads.

Two things that bite:

- **The probe scans from the remote account's `~`.** A project living outside the home directory (mounted under `/data/...`, say) has none of these files where the probe looks, so the tab stays empty.
- A host with no harness and no ledger falls back to an `inferred` batch built from start-prompt / quality-report / handoff files from the last 48 hours: it lists artifacts and draws no stages. With nothing at all, the tab says there is no ledger and nothing landed in 48 hours.

So do not expect a lively board right after install. If the harness never runs and writes nothing, the plugin has nothing to draw and will not invent progress.

The session and collab lanes are separate: the probe also reads `~/.omo/agent/sessions`, `~/.local/share/opencode/opencode.db` and `~/.zcode/cli/db/db.sqlite` on the host. If none of those CLIs was ever used there, those two lanes show process rows only; the six stages are unaffected.

## Five-minute demo

No token needed — prove the chain with a public repo first:

```bash
corepack pnpm install && pnpm build
node scripts/bootstrap.mjs --profile demo --source dir:build/packages --demo
dsh --profile demo web
```

In the first boot log, `storage domains opened (11)` means the plugin mounted, `poll platform=github ok=true` means the collector really reached GitHub, `p5 idle: withFleet=false` means fleet monitoring is off (the demo config has no hosts). Full walk-through, real log lines and the limits of this check: [`docs/demo.md`](docs/demo.md).

![workbench layout](docs/img/workbench-layout.svg)

## Skills shipped with the package

One skill travels with the package: `skills/workbench-notify/SKILL.md`. dsh picks it up on install; nothing to install separately. It only decides when to raise one action card — without it the collection and the page still work, only the notification action is gone. The plugin needs no external skill; the cron and campaign tabs, however, read your task systems and engineering traces (see the section above).

## Release form

| Artifact | Form | State |
|---|---|---|
| npm tarball | `main: ./index.js` (esbuild output, ships `assets/`, `config.schema.json`, `LICENSE`) | Loads in dsh directly (measured in a fresh container on 0.2.1: install, both rows in seat, `p5 ready: 1 fleet source(s)`) |
| install bundle | `build/packages/<name>` (`main: ./index.js`) | `install_bundle` activates it (measured in the G1 E2E run) |

The npm package is produced by `node scripts/pack-npm.mjs` (`--pack` / `--publish`) from `build/`, i.e. the same esbuild output the `install_bundle` path uses, so the two forms cannot drift.

Nothing goes to npm before `scripts/release-gate.mjs` installs the very same tarballs twice: once in a clean Linux container, once on a real Mac (`scripts/gate-macos.sh`, throwaway `$HOME`, install → boot → uninstall → check the real `~/.dsh` did not move). `--publish` runs both legs and refuses on failure. The full process, the rules it enforces, and how to roll back are in [`docs/release.md`](docs/release.md).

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
