# 装依赖与安装顺序

这份文档回答一个问题：**从一台干净机器开始，到能在页面上看到数据，一共要装什么、按什么顺序、每步怎么确认。**

图里是同样的步骤，文字版在下面。

![安装顺序](img/install-flow.svg)

## 依赖清单

| 依赖 | 谁提供 | 为什么需要 | 缺了会怎样 |
|---|---|---|---|
| Node.js ≥ 22 | 系统 | dsh 用 `import()` 加载插件入口，只认纯 JS | 装得上也跑不起来，22 以下直接报错 |
| `gh` CLI | **不需要** | PR 详情走 HTTPS（`fetch`），有 token 就带上；以前走 `gh api` | 干净机器上每条 PR 都打 `unavailable: spawn gh ENOENT` |
| pnpm 10（实测版本） | `npm i -g pnpm@10` | `dsh plugin` 的实现是把参数转发给 profile 目录里的 pnpm | 第一条 `dsh plugin add` 就 `pnpm was not found`；pnpm 12 会多一步 `pnpm approve`（见下） |
| `@deepseek-ai/dsh`（`>=0.2.2-rc.1 <0.3`） | `npm i -g @deepseek-ai/dsh` | 宿主平台；注意 npm 上那个叫 `dsh` 的包是个无关的 shell | `dsh: command not found` |
| `agent-cron-dashboard` | 本仓 / npm | 工作台本体：采集、分析、Web 页、agent 工具 | 侧栏没有「工作台」 |
| `dsh-forge-gitcode` | 本仓 / npm | GitCode 的 PR/CI/可合并性接入 `ctx.forge` | 社区看板里 GitCode 一栏恒为 `down` |
| `python3`（被巡检机） | 目标机器的系统 | 会话探针 `agent_status_probe.py`，只用标准库 | 那台机的协同连线/作战全景为空，其余照常 |
| ssh 免密（被巡检机） | 你自己配 | 探针脚本通过 `ssh` 的 stdin 喂给远端执行 | 那台机的源报错，界面上标红 |
| `GITHUB_TOKEN`（可选） | 环境变量 | 私有仓、更高 API 限额 | 公开仓仍可匿名读，只是容易被打限流 |
| `GITCODE_TOKEN`（可选） | 环境变量 | GitCode 的 `private-token` 头 | GitCode 侧整块 `down`，GitHub 侧不受影响 |

**凭据只写环境变量名**：配置里是 `tokenEnv: GITHUB_TOKEN`，不是 token 本身。写 token 字面值会被配置校验直接拒掉——这是故意的，免得配置一分享就泄露。

## 顺序（每一步都带确认办法）

```bash
# 1. Node
node -v                     # 要 v22.x 或更高

# 2. pnpm
npm i -g pnpm@10 && pnpm -v      # 12 也能装，但会要求 pnpm approve 才能落 tarball 依赖

# 3. 平台
npm i -g @deepseek-ai/dsh && dsh --version

# 4. profile（名字自取，下文用 workbench）
dsh plugin --profile workbench install

# 5. 两个包
dsh plugin --profile workbench add agent-cron-dashboard
dsh plugin --profile workbench add dsh-forge-gitcode

# 6. 配置（见下节；空着就是空板子）
#    ~/.dsh/profiles/workbench/cordis.patch.yml

# 7. 验证，再启动
dsh --profile workbench --dump-config | grep -E "workbench|forge-gitcode"
dsh --profile workbench web
```

第 7 步是硬门槛：`--dump-config` 里必须同时出现 `name: agent-cron-dashboard` 和 `name: dsh-forge-gitcode`。只看到一个，说明有一个包没装上，别急着开页面。

一条命令也能走完 1–7（含配置和自检）：

```bash
node scripts/bootstrap.mjs --profile workbench --demo
```

源码仓里才有的脚本；只想看它打算干什么，加 `--dry-run`。

## 最小可用配置

写进 `~/.dsh/profiles/workbench/cordis.patch.yml`：

```yaml
- id: workbench
  config:
    identities:
      - platform: github
        username: your-github-login        # 只用来标是谁的 issue/PR
        tokenEnv: GITHUB_TOKEN             # 可选；不填就走匿名
    watch:
      repos:
        - https://github.com/you/your-repo
    withFleet: true
    fleet:
      - id: my-host
        kind: agent-status-ssh
        ssh:
          host: my-host                    # ~/.ssh/config 里的别名
```

字段全集见包内 `config.schema.json`。三种数据源各自独立：不填 `watch.repos` 就没有社区看板，不填 `fleet` 就没有巡检，互不影响。

## 三块数据从哪来（这条不搞清，装完就是一整块空板）

工作台五栏，只有社区那两栏是插件自己抓的；巡检和全景读的是你机器上已有的账。账不在，栏就空着。

### 一、社区 PR / Issue：自带

配 `identities` 和 `watch.repos` 就有。token 可选，公开仓匿名也能读，只是每小时 60 次容易见底。

### 二、定时任务：外接，至少接一个

插件不带调度器，只读任务系统的账本。四类源，按你手上有什么挑：

```yaml
- id: workbench
  config:
    withFleet: true
    fleet:
      # A. 远端 Hermes，最常见的一类
      - id: task-host
        kind: hermes-ssh
        ssh:
          host: task-host                     # ~/.ssh/config 别名
          # 不是默认 ~/.hermes 布局时才补下面几行
          # jobsJson: /path/to/.hermes/cron/jobs.json
          # dbPath: /path/to/.hermes/state.db
          # errorsLog: /path/to/.hermes/logs/errors.log
          # layout: executions              # 新版把运行记录放 cron/executions.db

      # B. 本机装了 jiuwenswarm
      - id: local-swarm
        kind: jiuwenswarm-local
        paths:
          state: /path/to/jiuwenswarm        # 里面要有 agent/home/cron_jobs.json

      # C. 你自己的 sqlite 任务表
      - id: my-scheduler
        kind: ssh-sqlite
        ssh:
          host: task-host
          dbPath: /path/to/jobs.db
        query: SELECT id, name, schedule, last_status FROM jobs

      # D. 只想要会话、协同和全景（这一类不提供定时任务）
      - id: agent-host
        kind: agent-status-ssh
        ssh:
          host: agent-host
```

几个会踩的点：

- `ssh-sqlite` 的 `query` 是必填的**任务列表**查询；运行记录、错误流分别用 `runsQuery`、`errorsQuery` 补，`jobsQuery` 用于任务列表换一种取法。
- 所有 SQL 只认单条 `SELECT`。`INSERT` / `UPDATE` / `DELETE` / `PRAGMA` / `ATTACH` 在配置校验阶段就被拒，跑不到适配器里。
- `agent-status-ssh` 只接受 `ssh.host` 和 `ssh.sshOptions`，塞 `dbPath`、`jobsJson`、`query` 会被点名拒掉——探针自己决定读什么。
- 凭据一律写环境变量名，不写字面值。

接上以后启动日志会有 `p5 ready: N fleet source(s)`。N 是你启用的源数，写 `0` 就是一条都没接上，两栏保持空。

### 三、作战 · 全景：画的是已经发生的事

这条的第一前提不是 ssh，是**目标机上跑着 OMO Master Harness**（或按同一套约定落盘的等价编排 skill）。六步状态机本来就是这套 harness 的纪律：它写 plan、跑双精度、送外审、下发实施、收批报告、提 PR，每一步在盘上留一份东西，插件才有得画。没这套 skill，装完只是挂了个显示器。

那条六步状态机（写 plan → 双精度 → 外审 → 实施 → 批报告 → 提 PR）从目标机器的工程痕迹里投影出来。要有东西看，那台机上得留下这些：

| 文件 | 给页面什么 |
|---|---|
| `~/project/report/*主控台账*.md` | 六段状态的唯一来源，harness 每批写一张 |
| `~/.omo/agent/projects/*/senpi-task/tasks/*.json` | 装配员（worker）在干什么，主控到 worker 的连线靠 `parent_session_id` |
| `~/.omo/agent/rpc/shards/*.meta.json` | 主控会话分片；缺了 worker 会掉成孤点 |
| `~/.omo/agent/sessions/*/*.jsonl` | 会话停在哪、最后说了什么 |
| `~/project/*/.omo/evidence/*/steps.json` | 还挂着的 running 步和真实耗时，台账没写时靠它标「在飞」 |
| 远端 `python3` + ssh 免密 | 探针执行的前提，只读不写 |

**探针从远端账号的 `~` 开始扫。** 项目放在家目录之外（比如挂到 `/data/...`），上面这些一个都读不到，全景恒空。要么把项目放家目录下，要么在家目录里建软链指过去。

没有台账的机器会退一步：读 `~/project/report/` 下的启动提示词、质量报告、交接文档（48 小时内，最多 5 个），拼出一条标着 `inferred` 的推断批次，只列文件、不画六步。什么都没有，那栏显示「没台账，48 小时里也没有落下的产物」。

会话和协同那两块另算：探针还读远端 `~/.omo/agent/sessions/**/*.jsonl`、opencode 的 `~/.local/share/opencode/opencode.db`、zcode 的 `~/.zcode/cli/db/db.sqlite`。这几个 CLI 一个都没用过，那两块就只剩进程行，六步和台账不受影响。

这套东西是观测，不是模拟。harness 不跑、不落这些文件，页面就没有内容，插件也不会替你编一段进度出来。

## pnpm 11/12：别信 “Packages awaiting approval”，它会装出半条命

pnpm 11/12 对 tarball 依赖加了供应链审批。装的时候会看到：

```
Packages awaiting approval:
  agent-cron-dashboard (tarball)  skills
Run "pnpm approve" to review the packages awaiting approval.
```

在容器里（pnpm 10）这包是装好的；在 macOS + pnpm 12.18.0 上实测是**假的**：`--dump-config` 里两行都在席，`node_modules/` 却是空的，`dsh web` 一启动就 `Cannot find module .../agent-cron-dashboard/index.js`。所以「行在席」不等于「代码在盘上」。

`scripts/bootstrap.mjs` 现在的做法是：检测到 pnpm 11+，就顺手在 `~/.dsh/.tools/pnpm10` 装一套 pnpm 10，profile 那几步全部走它；装完再逐个检查 `node_modules/<name>/index.js` 是否真在，不在就报 `installed but not on disk` 并退出。

## 装上之后为什么还是空的

因为「挂载」和「采集」是两件事。启动日志会直说原因，把这几句认全就够排查了：

| 日志 | 意思 | 怎么办 |
|---|---|---|
| `p2 idle: identities[] or watch.repos[] is empty` | 没有仓库可看 | 填 `watch.repos` |
| `p5 idle: withFleet=false` | 巡检没开 | 配置加 `withFleet: true` 和 `fleet[]` |
| `p5 ready: 0 fleet source(s)` | 巡检开了，但一条源都没接 | 至少接一个任务源（见上一节），否则定时任务两栏必然空 |
| `digest cron skipped` | 宿主没给 cron 服务，日摘要挂不上 | 每天那封摘要不会自己发；采集和页面不受影响 |
| `p9: the agent-status probe asset is missing` | 包里缺探针脚本 | 0.2.0 的 npm 包就是这样，升到 0.2.1 |
| `identity gitcode state=down` | 没配 GitCode 令牌 | 设 `GITCODE_TOKEN` 并在 `identities` 里加一行 |
| `no LLM service is mounted` | profile 没配模型 | 分析结果会停在 pending，采集本身不受影响 |

## 卸干净（别留 profile 目录）

装的时候如果 pnpm 是 11/12，bootstrap 会替你装一套 pnpm 10 放在 `~/.dsh/.tools/pnpm10`。**卸载也得用它**，否则 `dsh plugin remove` 会报 `node_modules was installed with a different major version of pnpm`，包删不掉、行还留在席上——macOS 上实测过。

```bash
# 有钉住的 pnpm 10（pnpm 11/12 的机器）
PATH="$HOME/.dsh/.tools/pnpm10/bin:$PATH" \
  dsh plugin --profile workbench remove agent-cron-dashboard dsh-forge-gitcode

# 本来就是 pnpm 10 的机器，直接
dsh plugin --profile workbench remove agent-cron-dashboard dsh-forge-gitcode
```

bootstrap 装完最后一行会直接把这条命令打出来，连 PATH 一起，照抄即可。

确认干净的两条命令：`dsh --profile workbench --dump-config | grep -cE 'agent-cron-dashboard|dsh-forge-gitcode'` 应该是 `0`，`ls ~/.dsh/profiles/workbench/node_modules` 应该是空的。要连 profile 一起清掉，`rm -rf ~/.dsh/profiles/workbench` 即可，storage 在 `~/.dsh/storages` 下，不动它就只是留了个空壳。
