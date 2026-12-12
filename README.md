# agent-cron-dashboard

dsh（DeepSeek Harness）个人工作台插件：跨社区 PR/Issue 监控 ＋ 定时任务（cron／fleet）巡检，带错误分析与解决追踪，以及 Web 工作台页。

版本 `0.2.1`（MIT，Copyright (c) 2026 nawenyu）｜monorepo 双包：`packages/agent-cron-dashboard`（主 bundle）与 `packages/dsh-forge-gitcode`（GitCode forge provider）。

## 前置条件

- **Node.js 22**（`node -v` 要 ≥ 22）。
- **dsh 平台本体**：`npm i -g @deepseek-ai/dsh`。本仓 `engines.dsh` 是 `>=0.2.2-rc.1 <0.3`，实测用的是 `0.2.2-rc.5`。
- **pnpm 在 PATH 上**：`npm i -g pnpm`。`dsh plugin` 的实现是把参数转发给 profile 目录里的 pnpm，缺了会直接 `pnpm was not found`。
- 只有当你要**巡检别的机器**时，才需要额外两样：到那台机的 ssh 免密登录，和远端有 `python3`（探针脚本只用标准库）。
- 想看**作战 · 全景**的话，目标机上还得跑着 OMO Master Harness（或按同一套约定落盘的编排 skill），它把台账和 `.omo/` 写在家目录下。不做这块，其他四栏照常。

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

## 装什么、什么顺序

一条命令能走完，但最好知道它在干什么：

```bash
node scripts/bootstrap.mjs --profile workbench --demo     # 装 + 写 demo 配置 + 自检
node scripts/bootstrap.mjs --profile workbench --dry-run  # 只看它打算跑什么
```

它按固定次序做七件事，跳步会在第三步就失败（`dsh plugin` 只是把参数转发给 profile 里的 pnpm）：

![安装顺序](docs/img/install-flow.svg)

| 依赖 | 谁提供 | 缺了会怎样 |
|---|---|---|
| Node.js ≥ 22 | 系统 | 装得上也跑不起来 |
| pnpm | `npm i -g pnpm` | 第一条 `dsh plugin add` 报 `pnpm was not found` |
| `@deepseek-ai/dsh`（`>=0.2.2-rc.1 <0.3`） | `npm i -g @deepseek-ai/dsh` | `dsh: command not found` |
| `agent-cron-dashboard` | npm / tarball / 本仓 build | 侧栏没有「工作台」 |
| `dsh-forge-gitcode` | 同上 | GitCode 一栏恒为 `down` |
| `python3` + ssh 免密（被巡检机，可选） | 目标机器 | 那台机的协同连线为空，其余照常 |
| `GITHUB_TOKEN` / `GITCODE_TOKEN`（可选） | 环境变量 | 公开仓仍可匿名读；GitCode 侧整块 down |

细节和每一步的确认办法在 [`docs/install.md`](docs/install.md)；空板子怎么排查也写在那里面（启动日志那几行各自什么意思）。

## 装完看不到东西？三块数据各有各的主人

工作台五栏，只有社区那两栏是这个插件自己抓的。剩下两栏是「读别人的账」，没账就是空的。

| 你看到的 | 数据从哪来 | 要做什么 |
|---|---|---|
| 社区 · PR / 社区 · Issue | 插件自己轮询 GitHub / GitCode | 配 `identities` + `watch.repos`，有 token 更好 |
| 巡检作战指挥仓 / 巡检任务详情 | 你机器上已经在跑的任务系统，插件只读不写 | `fleet[]` 里至少接一个任务源，见下 |
| 作战 · 全景 | 目标机器上的工程痕迹（主控台账、`.omo/`） | 接 `agent-status-ssh` 源，且那台机真跑过批 |

### 定时任务栏：不接源就永远是空的

插件不带调度器，也不替你发任务。它读的是现成任务系统的账本，支持四种：

| kind | 读什么 | 前提 |
|---|---|---|
| `hermes-ssh` | 远端 Hermes 的 `~/.hermes/cron/jobs.json`、`~/.hermes/state.db`、`~/.hermes/logs/errors.log`；`layout: executions` 时读 `cron/executions.db` | 那台机装着 Hermes 且真跑过任务，ssh 能免密上去 |
| `jiuwenswarm-local` | 本机的 `agent/home/cron_jobs.json`、`agent/.checkpoint/cron_run_ledger.db` | 本机装过 jiuwenswarm |
| `ssh-sqlite` | 远端任意 sqlite 里的任务表和运行表，SQL 由你写（只认单条 `SELECT`） | 你自己维护这套表 |
| `agent-status-ssh` | 不提供任务。它量的是会话、协同 worker 和全景 | 只想要全景就接这个 |

一个都不接，`withFleet: true` 也只是让启动日志多一句 `p5 ready: 0 fleet source(s)`，那两栏一直空着。**这是没接上，不是装坏了。**

只读到 `jobs.json` 时，详情页有任务名和排期，但没有历史：运行记录和失败原因要 `state.db`（新版布局是 `cron/executions.db`）和 `errors.log` 才拿得到。这几个路径读不到，定时任务栏就只有一张任务清单。

接 Hermes 的最小写法（写进 profile 的 `cordis.patch.yml`）：

```yaml
- id: workbench
  config:
    withFleet: true
    fleet:
      - id: task-host
        kind: hermes-ssh
        ssh:
          host: task-host            # ~/.ssh/config 里的别名
```

远端不是默认的 `~/.hermes` 布局（比如装在别的用户下、或者新版把运行记录放进 `cron/executions.db`），再用 `ssh.jobsJson` / `ssh.dbPath` / `ssh.errorsLog` / `layout` 一个个改过去。写的都是路径，不是凭据。

### 作战 · 全景：画的是你流程的进度，不是插件内置的流程

这条的**第一前提是目标机上跑着 OMO Master Harness**（或者按同一套约定落盘的等价编排 skill）。那六个阶段——写 plan、双精度、外审、实施、批报告、提 PR——本来就是这套 harness 的纪律，插件只是把它落到盘上的痕迹画成图。它读这些：

- `~/project/report/*主控台账*.md` —— 六段状态的唯一来源，harness 每批写一张。
- `~/.omo/agent/projects/*/senpi-task/tasks/*.json` —— 派出去的装配员任务，主控到 worker 的连线靠 `parent_session_id`。
- `~/.omo/agent/rpc/shards/*.meta.json` —— 主控会话的分片；缺了，worker 会掉成孤点。
- `~/.omo/agent/sessions/*/*.jsonl` —— 会话停在哪、最后一句说了什么。
- `~/project/*/.omo/evidence/*/steps.json` —— 还挂着的 running 步和真实耗时。台账没写进度时，靠它补一条「在飞」的批。
- 远端 `python3` + ssh 免密 —— 探针在远端跑，只读不写。

两个容易踩的点：

- **探针从远端账号的 `~` 开始扫。** 项目放在家目录之外（比如挂到 `/data/...`），台账和 `.omo` 一个都读不到，全景就是空的。
- 没装 harness、也没写台账的机器会退一步：按 48 小时内落下的「启动提示词 / 质量报告 / 交接文档」给一条标着 `inferred` 的推断批次，只列产物，不画六步。什么都没有，那栏显示「没台账，48 小时里也没有落下的产物」。

所以别指望装完就有一张热闹的图。harness 不跑、不落文件，插件就没有东西可画，它不会替你编进度。

会话和协同那两块另算：探针还读远端 `~/.omo/agent/sessions`、opencode 的 `~/.local/share/opencode/opencode.db`、zcode 的 `~/.zcode/cli/db/db.sqlite`。这几个 CLI 一个都没用过，那两块就只有进程行，六步不受影响。

## 5 分钟打样

不用改配置，先用本项目自己的公开仓把链路跑通：

```bash
corepack pnpm install && pnpm build
node scripts/bootstrap.mjs --profile demo --source dir:build/packages --demo
dsh --profile demo web
```

第一次启动的日志里，`storage domains opened (11)` 说明插件本体起来了，`identity github state=up` 说明身份认出来了（不需要装 `gh`），`poll platform=github ok=true considered=43` 说明采集真打到 GitHub 了，`p5 idle: withFleet=false` 说明巡检没开（demo 没填机器）。匿名每小时只有 60 次，跑两次就会看见 403，`export GITHUB_TOKEN=...` 即解。完整走查、真实日志、以及「这一步证明不了什么」都在 [`docs/demo.md`](docs/demo.md)。

![工作台结构](docs/img/workbench-layout.svg)

## 随包的 skill

包里带一个 skill：`skills/workbench-notify/SKILL.md`。安装时跟包一起被 dsh 带走，不需要单独装。它只决定「什么时候提一张动作卡」——缺了不影响采集和页面，只影响通知动作。插件本身不依赖外部 skill；但页面上的定时任务和全景读的是你任务系统、工程痕迹里的东西，见上面那节。

## 发布形态

| 产物 | 形态 | 现状 |
|---|---|---|
| npm tarball | `main: ./index.js`（esbuild 产物，含 `assets/`、`config.schema.json`、`LICENSE`） | 可被 dsh 直接加载（0.2.1 在全新容器里实测：装包 → 两行在席 → `p5 ready: 1 fleet source(s)`） |
| install bundle | `build/packages/<name>`（`main: ./index.js`） | `install_bundle` 激活成功（G1 E2E 实测） |

npm 包由 `node scripts/pack-npm.mjs`（`--pack` / `--publish`）从 `build/` 产出，和 `install_bundle` 用的是同一份 esbuild 产物，所以两条路不会跑偏。

### 发布前必须过闸门（两条腿）

`--publish` 会先跑 `scripts/release-gate.mjs`，把和真要发的一模一样的 tarball 真装两遍：

- **Linux 干净容器**：`bootstrap --demo` 装 → `dsh web` 起 60 秒 → 读日志。装不上、探针丢了、缺 `gh`、pnpm 缺 peer，命中一条就 `exit 1`。
- **macOS 真机**（`scripts/gate-macos.sh`）：一次性 `$HOME` 里装 dsh、装两个包、起 45 秒、按原 pnpm 卸干净，再核对真实 `~/.dsh` 一个字节没动。pnpm 11/12 装出空壳、`/tmp` 软链导致脚本静默退出这类问题只有这条腿抓得到。

```bash
export RELEASE_GATE_HOST=<能跑 docker 的机器 ssh 别名>
export RELEASE_GATE_MAC_HOST=<macOS 的 ssh 别名>
node scripts/pack-npm.mjs --publish              # 先过闸门，再 npm publish
node scripts/release-gate.mjs --dry-run          # 只看它打算干什么
```

完整流程、判定规则、绕过与回滚都写在 [`docs/release.md`](docs/release.md)。`--skip-gate` 只在真出事时用，会打一行警告。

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
