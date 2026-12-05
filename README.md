# agent-cron-dashboard

dsh（DeepSeek Harness）个人工作台插件：跨社区 PR/Issue 监控 ＋ 定时任务（cron／fleet）巡检，带错误分析与解决追踪，以及 Web 工作台页。

版本 `0.1.0`（MIT，Copyright (c) 2026 nawenyu）｜monorepo 双包：`packages/agent-cron-dashboard`（主 bundle）与 `packages/dsh-forge-gitcode`（GitCode forge provider）。

## 快速上手（安装与激活）

```bash
corepack pnpm install && pnpm build        # 构建出 build/packages/<包名>（dsh 加载器只吃纯 JS）
dsh plugin --profile <你的profile> add build/packages/agent-cron-dashboard
dsh plugin --profile <你的profile> add build/packages/dsh-forge-gitcode
dsh --profile <你的profile> --dump-config   # 确认 workbench / forge-gitcode 两行在席
```

三步之后打开宿主 Web 页，侧栏出现「工作台」入口即激活成功。**当前安装面以 `build/packages` bundle 形为准**（见下节发布形态）。

## 发布形态（现状，owner D-06 待裁）

| 产物 | 形态 | 现状 |
|---|---|---|
| npm tarball | `main: ./src/index.ts`（TS 源形） | 可被 npm 安装，但 Node 22 拒绝在 `node_modules` 内剥离类型，`import()` 报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`；主包另缺 `contracts/events.ts`。**当前不可消费** |
| install bundle | `build/packages/<name>`（`main: ./index.js`，相对导入已内联） | `install_bundle` 激活成功（G1 E2E 实测） |

两种产物不可混链。完整实测（命令／rc／错误原文）见 `.omo/evidence/p8-master/p8-repo-form-factor.md`。

## 两个发布包

| 包 | 角色 | 现状 |
|---|---|---|
| `packages/agent-cron-dashboard` | 主 bundle：host 服务（配置校验／存储域／采集／分析／通知）＋ Web 工作台页＋ agent 工具 | P0–P7 完成，P8 发布面在办 |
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
