# agent-cron-dashboard

dsh（DeepSeek Harness）个人工作台插件：跨社区 PR/Issue 监控 ＋ 定时任务（cron／fleet）巡检，带错误分析与解决追踪，以及 Web 工作台页。

版本 `0.2.1`（MIT，Copyright (c) 2026 nawenyu）｜monorepo 双包：`packages/agent-cron-dashboard`（主 bundle）与 `packages/dsh-forge-gitcode`（GitCode forge provider）。

## 前置条件

- **Node.js 22**（`node -v` 要 ≥ 22）。
- **dsh 平台本体**：`npm i -g @deepseek-ai/dsh`。本仓 `engines.dsh` 是 `>=0.2.2-rc.1 <0.3`，实测用的是 `0.2.2-rc.5`。
- **pnpm 在 PATH 上**：`npm i -g pnpm`。`dsh plugin` 的实现是把参数转发给 profile 目录里的 pnpm，缺了会直接 `pnpm was not found`。
- 只有当你要**巡检别的机器**时，才需要额外两样：到那台机的 ssh 免密登录，和远端有 `python3`（探针脚本只用标准库）。

## 装上（三条路，按你手上的东西选一条）

**A. 从 npm 装（0.2.1 起 npm 包里就是构建好的 JS，不用自己 build）**

```bash
npm i -g @deepseek-ai/dsh pnpm
dsh plugin --profile <你的profile> add agent-cron-dashboard
dsh plugin --profile <你的profile> add dsh-forge-gitcode
dsh --profile <你的profile> --dump-config     # 看到 workbench / forge-gitcode 两行即在席
```

**B. 从 tarball 装（离线、或包还没进 registry）**

```bash
dsh plugin --profile <你的profile> add ./agent-cron-dashboard-0.2.1.tgz
dsh plugin --profile <你的profile> add ./dsh-forge-gitcode-0.2.1.tgz
```

**C. 从源码仓装**

```bash
corepack pnpm install && pnpm build        # 构建出 build/packages/<包名>
dsh plugin --profile <你的profile> add build/packages/agent-cron-dashboard
dsh plugin --profile <你的profile> add build/packages/dsh-forge-gitcode
```

装上之后插件是"挂着但没接活"的状态：`identities` / `watch.repos` / `fleet` 默认都是空集合，采集不会启动（启动日志里会写 `p2 idle: identities[] or watch.repos[] is empty`）。**要看到数据，得先填配置**——形参见包内 `config.schema.json`（仓根 `contracts/config.schema.json` 同源）。

一份最小可跑的配置（写进 profile 的 `cordis.patch.yml`）：

```yaml
- id: workbench
  config:
    identities:
      - platform: github
        username: your-github-login
        tokenEnv: GITHUB_TOKEN          # 只写环境变量名，写 token 字面值会被拒
    watch:
      repos:
        - https://github.com/you/your-repo
    withFleet: true
    fleet:
      - id: my-host
        kind: agent-status-ssh
        ssh:
          host: my-host                  # ~/.ssh/config 里的别名即可
```

## 发布形态

| 产物 | 形态 | 现状 |
|---|---|---|
| npm tarball | `main: ./index.js`（esbuild 产物，含 `assets/`、`config.schema.json`、`LICENSE`） | 可被 dsh 直接加载（0.2.1 在全新容器里实测：装包 → 两行在席 → `p5 ready: 1 fleet source(s)`） |
| install bundle | `build/packages/<name>`（`main: ./index.js`） | `install_bundle` 激活成功（G1 E2E 实测） |

npm 包由 `node scripts/pack-npm.mjs`（`--pack` / `--publish`）从 `build/` 产出，和 `install_bundle` 用的是同一份 esbuild 产物，所以两条路不会跑偏。

## 两个发布包

| 包 | 角色 | 现状 |
|---|---|---|
| `packages/agent-cron-dashboard` | 主 bundle：host 服务（配置校验／存储域／采集／分析／通知）＋ Web 工作台页＋ agent 工具 | P0–P8 完成（npm 包与 install bundle 双形态均已实测） |
| `packages/dsh-forge-gitcode` | GitCode（api/v5）的 forge provider——PR/MR 状态、检查、可合并性接入 `ctx.forge` | 功能面完成，能力边界见包 README「已知限制」 |

市场索引：根 `market/index.json`（格式 1，`source=git` 指向本仓 package 子目录）；校验件 `node scripts/p8-market-index-check.mjs`。

## 功能概览

- **社区监控**：GitHub `search/issues` ＋ GitCode `/user/issues` 轮询「我提交的 issue」，快照只写变化字段；PR 监控与种子摘要。
- **fleet 巡检**：多源（SSH／本地 sqlite／jiuwenswarm）定时任务状态、失败指纹、等级评估、resolver 建议（只生成 `workbench_resolve` 调用文本，页面零写）。
- **错误分析闭环**：错误事件管线（codec 键安全化）、分析记录与解决步骤台账（六键，不含 samples）。
- **Web 工作台页**：巡检看板（light/dark 同判）、Issue/PR 表、日摘要。
- **通知**：`workbench-notify` skill（`skills/workbench-notify/SKILL.md`）。
- **已知限制**：`.omo/evidence/p8-master/p8-known-limits.md`（随批报告引用）。

## 开发

```bash
corepack pnpm install
pnpm test                     # vitest 全量（648+ 用例）
pnpm typecheck                # tsc --noEmit
pnpm build                    # TS -> build/packages/<name>/
pnpm sync:contracts           # 契约改后同步包内副本（ADR P0-4）
node scripts/probe-domains.mjs    # 七个存储域在真实 json 后端上开域读写
bash scripts/smoke-p0.sh         # 全量冒烟
```

## 契约与目录

```
contracts/           冻结契约：fleet-source / events / records / forge-provider + config.schema.json + adr/
fixtures/            真实样本与测试语料
market/              插件市场索引（格式 1）
scripts/             build / sync / probe / gate
packages/            两个发布包（TS 源码，pnpm build 产出纯 JS）
test/                vitest 用例
```

跨 plan 只依赖 `contracts/`；改契约必须写 `contracts/adr/P<N>-<slug>.md`（母纲 §6）。

## 文档

设计与计划为仓外文档（`../docs/设计方案.md`、`../plan-of-plans/母纲.md`、`../docs/handoff/`；按本仓所在 monorepo 父目录解析）。
