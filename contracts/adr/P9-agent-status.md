# ADR P9-1：agent-status-ssh 源与 agent 会话记录增量

- 批次：P9（三机 coding agent 状态源）｜日期：2026-12-06
- 动机：三机（thunder/gmk/macmini）三引擎（omo/opencode/zcode）会话状态需进工作台。实探测证
  thunder 无 sqlite3 CLI、macmini 库 1.8GB、omo 无 SQL 面、活体判定需 /proc 交叉——现役四形白名单
  与 ssh-sqlite 泛化均不可承载（详设 §5），故新增本 kind 与一次性 stdin 探针形。

## 决策

1. 新 fleet kind `agent-status-ssh`，**一机一源**；jobId＝引擎名 `omo|opencode|zcode`。
2. 探针 `packages/agent-cron-dashboard/assets/agent_status_probe.py`（stdlib only）由宿主经
   `ssh <host> python3 - --engine=all` 的 **stdin** 喂入，一次吐全引擎 JSON；零落盘、零驻留。
3. 评级器、事件词表、`log-tail` 九面**零改动**：会话迁移仍只产 P5 四键；timeout/critical 通知走
   `ErrorEntry → ErrorPipeline`（P6 台账），不新增 ChangeKind。

## 变更面

| # | 变更 | 文件 | 性质 |
|---|---|---|---|
| 1 | `FleetSourceKind` 增 `'agent-status-ssh'` | `contracts/fleet-source.ts` | 加法（既有三值不动） |
| 2 | `RemoteReadonly` 增第五形 `probe-exec`（`{ kind:'probe-exec'; script: string; args?: readonly string[]; timeoutMs: number }`，`script` 只经 stdin、永不进命令串）；`RunRemoteDeps.spawn` 增可选第 5 形参 `stdin?: string`；`assertReadOnly` 增 `python3 -` 分支（参数逐项 `^--[a-z-]+=[A-Za-z0-9_.:+-]{0,64}$`，`+` 为时区偏移预留）；探针单次超时 **45 000ms** | `src/fleet/ssh-exec.ts` | 加法（既有四形校验不动） |
| 3 | `FleetWatchTables` 增可选 `agentSessions`（`get/put/keys/delete`）；`FleetWatchOptions.onErrors?` 显式回调，**仅** `agent-status-ssh` 轮次在既有 `fetchErrorEntries` 之后调用；`setErrorSink()` 供 `mountP6` 在管线就绪后注入 `ErrorPipeline.ingest`（`hermes-ssh` 的 `cron_run_events` bridge 零感知） | `src/fleet/fleet-watch.ts` | 加法可选（无表/无回调时既有行为逐字节不变） |
| 4 | 冻结记录 `AgentSessionRecord`：`sourceId: string`、`machine: string`、`engine: 'omo'\|'opencode'\|'zcode'`、`sessionId: string`、`state: 'running'\|'waiting'\|'idle'\|'failed'\|'unknown'`、`title: string\|null`、`model: string\|null`、`lastActivityAt: string`（ISO）、`heartbeatAt: string\|null`、`tokensToday: number\|null`、`waitingOn: string\|null`（全部 `readonly`）；**不得引入未内联的跨文件类型导入**（`sync-contracts` 的 `records-types` 生成只剥 import 并内联 `ChangeEvent`/`FleetRunStatus`） | `contracts/records.ts` | 加法新记录 |
| 5 | `SOURCE_KINDS` 增值（`contracts/config-validate.ts:45`）；`src/config.ts` 的 `fleetSource.kind` 联合同步；`agent-status-ssh` 的 `ssh` 块只允许 `host`/`sshOptions`——**禁用键全集**＝顶层 `query`/`runsQuery`/`jobsQuery`/`errorsQuery`/`paths` 五键＋`ssh.dbPath`/`ssh.errorsLog` 两键，kind 分支显名拒绝；schema 增 `$defs.fleetSshAgent` 与对应 `allOf` 分支 | `contracts/config.schema.json`、`contracts/config-validate.ts`、`src/config.ts` | 加法枚举值＋分支 |
| 6 | `DomainTables` 增可选 `agentSessions`；`UiSnapshot.agents?`（**可选属性**）＋`SEGMENT_CAPS.agents=72`＋`emptySnapshot` 的 `missing[]` 增第七项 `workbench_fleet_agent_sessions`；`src/ui/data.ts` `PAGE_CAPS` 同步 `agents:72` | `src/ui/p7-routes.ts`、`src/ui/data.ts` | 加法（缺表 ⇒ `missing[]` 显名，既有六段不动） |
| 7 | **零改动显名**：`FleetJob/FleetRun/ErrorEntry/SourceHealth/SinceCursor/CursorRecord/CHANGE_LEVELS`＋`grade-fleet.ts` 评级语义＋`log-tail.ts` 九面全部原样；`hermes-ssh`/`jiuwenswarm-local`/`generic-ssh-sqlite` 三适配器文件零修改 | — | 否定性声明（静态断言锚 `test/fleet-agent-status.test.ts` 的 zero-drift 用例） |
| 8 | `src/index.ts` 接线：`buildSources` 第四分支（`makeRunRemote(target, {spawn}, 45_000)`）＋新存储域 `workbench_fleet_agent_sessions`（`DOMAINS` 8→9，`layout` 沿 jobs/cursors 默认形，表名 `sessions`）＋`snapshotTablesOf`/`fleetTables` 增 `agentSessions` 可选表＋`spawnProcess` 的 stdin 形参＋`mountP6` 的 `setErrorSink` 接线；适配器**交付协议**＝可选方法 `fetchSessions?(): Promise<AgentSessionRecord[]>`（不入冻结 `FleetSource` 必需面，watch 以类型守卫取用）＋`fetchErrorEntries` 仍按既有形返回，错误由 watch 显式喂管线 | `src/index.ts`、`src/fleet/agent-status-ssh.ts` | 加法（既有三分支与既有域零感知） |
| 9 | 生成拷贝重冻：`npm run sync:contracts`；`scripts/build-bundles.mjs` 拷贝清单增 `assets`，**按包 `existsSync(pkgDir/assets)` 条件拷贝**（`dsh-forge-gitcode` 无 assets，无条件 `cpSync` 必 ENOENT） | `scripts/sync-contracts.mjs` 产物、`scripts/build-bundles.mjs` | 配置同步义务显名 |
| 10 | **P9 附加 0（MacBook 实测 A3 根因）**：`withFleet` 从 `RowOptions` 下放到配置面——schema `withFleet: boolean`（default false）、`WorkbenchConfig.withFleet`、`config.ts` schemastery 同步；`mountP5` 判定＝`options.withFleet === true \|\| service.config.withFleet === true`（smoke 注入形零变更） | `contracts/config.schema.json`、`contracts/config-validate.ts`、`src/config.ts`、`src/index.ts` | 加法配置键 |

## 探针合同（packages/agent-cron-dashboard/assets/agent_status_probe.py）

- 单文件 stdlib-only Python；宿主经 ssh stdin 喂入 `python3 - --engine=all`；stdout 单 JSON。
- 段形：`{schema, machine, generatedAt, engines: {omo: {present, sessions:[≤40]},
  opencode: {...}, zcode: {present, sessions, presencePids?: number[], runningSince?: number}},
  processScan: [{pid, exe}], truncated}`；session 项
  `{id, title, model, startedAt, lastActivityAt, state, stopReason?, waitingOn?, tokensToday?}`。
- **引擎→exe basename 匹配表**：`opencode→'opencode'`、`zcode→'zcode'`（`zcode-cli`/`zcode.real`
  前缀族）、`omo→'omo'`；匹配不到 ⇒ `engine-process-absent` 独立形态。
- 只读四令：sqlite `mode=ro`；glob/stat/open 读；/proc 读（Linux）；`ps -axo pid,comm`（Darwin）。
- 红线：**零读 env/credential/`auth.json`/`rollout/model-io-sess_*.jsonl`**、`cmdline` 禁吐
  （`processScan` 键集合严格 `['pid','exe']`）；会话/标题（≤120 char）/输出（≤256KB）三帽；
  全部查询 LIMIT 有界。`-shm` read-mark 为只读打开的伴生行为，显式豁免。
- `--selftest` 覆盖：脱敏红线（假 `auth.json`/`rollout` 零读取零输出）、`processScan` 严格键集、
  体积帽、会话帽、零用户数据写入（对比 selftest 前后文件 mtime/size）。

## 映射要点

- job 槽合并：同引擎多会话共享一个 job，槽 `lastStatus` 取严重度最大态
  （failed/timeout > running > ok）；`FleetRun` 逐会话产，`exitDetail` 必带 session 短 id 前 8 位。
- 丢失面补偿：首见即 failed/timeout ⇒ 基线 run 之外必须（由 `fetchErrorEntries`）同产 ErrorEntry；
  会话消失 ⇒ 终态 `ok` run 显名 `session closed`；游标 48h 滚动 ≤200 槽，终态先淘汰。
- 错误封闭清单：`zcode model_usage status='error'`、`omo stopReason='error'`（error）；
  心跳超时、引擎进程消失、`engine-process-absent`（critical）。**探针失败不产 ErrorEntry**，
  只走 health=down＋退避＋`source-health-down`（momus P1-7）。
- 今日 token：opencode＝今日新建会话 tokens 列和；zcode＝`model_usage` 今日 `started_at` 聚合；
  omo＝今日文件 assistant `usage` 和（跨午夜按窗口近似，显名）。

## 受影响 plan

- P6：agent 错误流以 ErrorEntry 进既有指纹/台账/分析闭环，零契约变化。
- P7：页面新增「agent 状态」卡区读 `UiSnapshot.agents`；段帽交互与既有同则。
- P8：三机面配置默认 `enabled: false`（隐私边界，拍板项③），样例配置注记。

## 回滚

全部为加法变更；`git revert` 笔级回退后 `npm test` 复验即可回到 P7 收官形（无 `agents` 段）。
