# 5 分钟打样：装完到看见数据

目标是这件事：**装完不用改配置就能看到真实数据**，先确认链路通，再把真实仓库和机器填进去。

## 一、装

```bash
git clone https://github.com/slamdunk111/agent-cron-dashboard.git
cd agent-cron-dashboard
corepack pnpm install && pnpm build
node scripts/bootstrap.mjs --profile demo --source dir:build/packages --demo
```

`--demo` 会写一份最小配置：本项目的公开仓（`slamdunk111/agent-cron-dashboard`）+ 仓库作者身份 + 不巡检任何机器。播种只认「这个身份自己开的 open PR」，所以身份不能随便换——想看你自己的仓库，就把 `username` 和 `watch.repos` 一起换掉。想先看看它要做什么，加 `--dry-run`。

最后一行输出就是验收点：

```
- verify: dsh plugin rows in seat
next: dsh --profile demo web
```

## 二、起

```bash
dsh --profile demo web
```

侧栏出现「工作台」即挂载成功。下面这段是干净容器里第一次启动的真实日志（不是编的），每一行都在说它能干什么、不能干什么：

```
workbench: storage domains opened (11)
identity github state=up message=""
p3 ready: 1 repo(s), interval 300000ms
health community:seed:github state=up message=""
p2 round: seeded 0 pr(s), stored 12 closed row(s), +0/-0 watch(es)
p2 ready: 0 pr watch(es), poll 300000ms
poll platform=github ok=true considered=43 changed=43 queued=43
p5 idle: withFleet=false in the config; the fleet watch stays unmounted
p6: no LLM service is mounted in this profile; every record stays pending (named)
p6: no hermes-ssh source with ssh.dbPath is configured; the cron_run_events bridge stays off (named)
p6 ready: greenRunsToVerify=3 retentionDays=90 bridge=off
```

看几件事：

- `storage domains opened (11)` —— 十一个存储域起来了，插件本体没问题。
- `identity github state=up` —— 身份认出来了，没让你去装 `gh`（2026-12-12 之前这里在干净机器上会打 `spawn gh ENOENT`）。
- `poll platform=github ok=true considered=43` —— 这一轮真读到了 43 条，链路通。
- `seeded 0 pr(s), stored 12` —— 播种只抓「这个身份自己开的 open PR」。本仓 12 个 PR 全合了，所以 open 是 0、已合入的 12 条照样进库给统计当分母。换成你有 open PR 的仓库，这里就会变成非 0。
- `p5 idle: withFleet=false` —— 巡检没开，因为 demo 配置没填机器。想开就加 `withFleet: true`。
- `p6: no LLM service` —— 没有模型，分析会停在 pending。采集和页面不受影响。

## 三、看什么

页面结构是这样（**结构示意，不是截图**）：

![工作台结构](img/workbench-layout.svg)

五个页签，数据源各管一摊：

| 页签 | 数据从哪来 | demo 下能看到吗 |
|---|---|---|
| 社区 PR | GitHub / GitCode 的 PR 列表与状态 | 能，本仓 12 条已合入的 PR；open 的 0 条 |
| 社区 Issue | 同上，issue 视角 | 能 |
| 巡检 | 各机的定时任务（hermes / jiuwenswarm / sqlite） | 不能，没配 `fleet[]` |
| 协同连线 | 各机的 agent 会话探针（ssh + python3） | 不能，同上 |
| 作战全景 | 各机的 `.omo` 台账 + 会话 | 不能，同上 |

后三个要看到东西，得有真机器。把 demo 配置里的 `fleet` 填上你的机器名（`~/.ssh/config` 的别名即可），确认那台机有 `python3`、能免密登录，重启就有。

## 四、换成自己的数据

编辑 `~/.dsh/profiles/demo/cordis.patch.yml`：

```yaml
- id: workbench
  config:
    identities:
      - platform: github
        username: your-login
        tokenEnv: GITHUB_TOKEN        # 私有仓或防限流才需要，值放环境变量
    watch:
      repos:
        - https://github.com/you/your-repo
    withFleet: true
    fleet:
      - id: my-host
        kind: agent-status-ssh
        ssh:
          host: my-host
```

改完重启 `dsh --profile demo web`。配置写错的字段会被校验器点出来（它只认 `config.schema.json` 里有的键），不会静默吞掉。

## 五、匿名 GitHub 会被限流（不是插件坏了）

不设 token 时走匿名 API，配额是 **60 次/小时/IP**。翻页加逐条详情很快就会见底，日志长这样：

```
health community:seed:github state=degraded message="slamdunk111/agent-cron-dashboard: HTTP 403"
health community:issue:github:code-yeongyu/oh-my-openagent/16426 state=degraded message="detail rate-limited: HTTP 403 remaining 0"
poll platform=github ok=false considered=0 changed=0 queued=0
```

这不是采集写错了，是 GitHub 说「你的额度用完了」。三种处理：

- 等一小时（配额按小时重置），
- `export GITHUB_TOKEN=...` 再启动（5000 次/小时；配置里已经写了 `tokenEnv: GITHUB_TOKEN`，不用改文件），
- 或者接受它：插件会把这台平台标成 `degraded`，其余页面照常。

## 六、这一步证明不了什么

诚实标一下边界：

- 这份打样验证的是**采集链路和插件挂载**，不是「页面在你浏览器里长得对」。容器里 `dsh web` 没有监听 HTTP 端口，所以页面渲染这一环没有截图可给，上面那张是结构示意。
- demo 用的是公开仓，所以**没有验证私有仓 token 那条路**（那条路要你的 token 才能验）。
- 巡检/协同连线/作战全景要真机器才有数据，demo 只保证它们「缺数据时写清原因」而不是报错。
