# 5 分钟打样：装完到看见数据

目标是这件事：**不填任何 token，也能看到真实数据**，先确认链路通，再把真实仓库和机器填进去。

## 一、装

```bash
git clone https://github.com/slamdunk111/agent-cron-dashboard.git
cd agent-cron-dashboard
corepack pnpm install && pnpm build
node scripts/bootstrap.mjs --profile demo --source dir:build/packages --demo
```

`--demo` 会写一份最小配置：一个公开仓（`octocat/Hello-World`）+ 匿名 GitHub + 不巡检任何机器。想先看看它要做什么，加 `--dry-run`。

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
p2 idle: identities[] or watch.repos[] is empty; the PR watch stays unmounted (named)
p3 ready: 1 repo(s), interval 300000ms
identity github state=up message=""
poll platform=github ok=true considered=5 changed=5 queued=0
health community:seed:github state=degraded message="octocat/Hello-World: 50 pages of open pull requests, only page 1 read"
p5 idle: withFleet=false in the config; the fleet watch stays unmounted
p6: no LLM service is mounted in this profile; every record stays pending (named)
```

看几件事：

- `storage domains opened (11)` —— 十一个存储域起来了，插件本体没问题。
- `p3 ready` / `poll platform=github ok=true` —— 采集真的打到 GitHub 了，`considered=5` 是这一轮看到的条目数。
- `p5 idle: withFleet=false` —— 巡检没开，因为 demo 配置没填机器。想开就加 `withFleet: true`。
- `p6: no LLM service` —— 没有模型，分析会停在 pending。采集和页面不受影响。

## 三、看什么

页面结构是这样（**结构示意，不是截图**）：

![工作台结构](img/workbench-layout.svg)

五个页签，数据源各管一摊：

| 页签 | 数据从哪来 | demo 下能看到吗 |
|---|---|---|
| 社区 PR | GitHub / GitCode 的 PR 列表与状态 | 能，`octocat/Hello-World` 的 PR |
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

## 五、这一步证明不了什么

诚实标一下边界：

- 这份打样验证的是**采集链路和插件挂载**，不是「页面在你浏览器里长得对」。容器里 `dsh web` 没有监听 HTTP 端口，所以页面渲染这一环没有截图可给，上面那张是结构示意。
- demo 用的是公开仓，所以**没有验证私有仓 token 那条路**（那条路要你的 token 才能验）。
- 巡检/协同连线/作战全景要真机器才有数据，demo 只保证它们「缺数据时写清原因」而不是报错。
