# agent-cron-dashboard

dsh（DeepSeek Harness）工作台插件。把三件事收进一个 Web 页面：我提交的 PR / issue、机器上定时任务跑得怎么样、以及按纪律推进的批处理走到哪一步。

Node.js ≥ 22 ｜ dsh `>=0.2.2-rc.1 <0.3` ｜ MIT

## 装之前先明白：数据不在这个插件里

它只是一张页面，把别处已经在跑的东西读出来。下面三块各有主人，缺一个就少一栏，不会报错，就是空的。

定时任务那一栏，读的是机器上真在跑的任务系统，最直接的是 Hermes。Hermes 把任务定义和运行记录落在 `~/.hermes/` 下，插件 ssh 过去读 `cron/jobs.json`，再要 `state.db`（或 `executions.db`）和 `logs/errors.log` 才拿得到失败原因。机器上没有 Hermes，或者 `fleet[]` 里一个都没配，这栏就是空板，启动日志会写 `p5 ready: 0 fleet source(s)`。`jiuwenswarm-local`、`ssh-sqlite` 也是一回事：先有任务系统，才有这一栏。

作战 · 全景画的是批处理走到哪一步，数据来自 **OMO Master Harness** 落盘的东西：`~/project/report/*主控台账*.md` 和 `~/.omo/agent/**`。没装这套 harness，或者没有按同一套约定在跑编排 skill，它不会替你编一张图，只会显示「没台账」。harness 底下那些 skill 也要装齐，缺一环就少一个阶段。

社区那两栏是插件自己去 GitHub / GitCode 拉的，配好 `identities` 和 `watch.repos` 就有。

一句话：先让 Hermes 和 OMO Master Harness 跑起来，再来看这面板有没有内容。

两个容易踩的坑：探针从远端账号的 `~` 开始扫，项目挂在家目录外，一个文件都读不到；只读到 `jobs.json` 时，详情页只有任务名和排期，运行记录和失败原因得靠 `state.db`（或 `executions.db`）加 `errors.log`。

## 安装

```bash
npm i -g @deepseek-ai/dsh pnpm@10
dsh plugin --profile <profile> install
dsh plugin --profile <profile> add agent-cron-dashboard
dsh plugin --profile <profile> add dsh-forge-gitcode    # 要接 GitCode 才需要
dsh --profile <profile> --dump-config                   # 看到 workbench / forge-gitcode 两行即在席
```

pnpm 11/12 会对 tarball 依赖要求 `pnpm approve`，`--dump-config` 里行在席但 `node_modules` 可能是空的；用 pnpm 10，或者看安装文档里钉住 10 的做法。

## 配置

写进 `~/.dsh/profiles/<profile>/cordis.patch.yml`：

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
      - id: task-host
        kind: hermes-ssh
        ssh:
          host: task-host               # ~/.ssh/config 里的别名
```

字段全集在随包 `config.schema.json`。`identities` / `watch.repos` / `fleet` 不填，插件就是挂着的，采集不启动。

## 文档

- 安装、依赖顺序、空板排查：<https://github.com/slamdunk111/agent-cron-dashboard/blob/main/docs/install.md>
- 五分钟打样（不用 token）：<https://github.com/slamdunk111/agent-cron-dashboard/blob/main/docs/demo.md>
- 发布流程与两条腿的发布门禁：<https://github.com/slamdunk111/agent-cron-dashboard/blob/main/docs/release.md>
- 仓库主页：<https://github.com/slamdunk111/agent-cron-dashboard>

## English

A dsh workbench plugin: community PR/issue watch, cron fleet monitoring, and a campaign view of batches run by your OMO Master Harness. The cron and campaign tabs read task systems and on-disk ledgers that already exist; the plugin does not generate them. Full dependency list and setup notes are in the repository README.

## License

MIT
