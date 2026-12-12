# agent-cron-dashboard

dsh（DeepSeek Harness）工作台插件。把三件事收进一个 Web 页面：我提交的 PR / issue、机器上定时任务跑得怎么样、以及按纪律推进的批处理走到哪一步。

Node.js ≥ 22 ｜ dsh `>=0.2.2-rc.1 <0.3` ｜ MIT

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

## 装完还是空的？因为两栏数据不是它自己产的

工作台五栏，只有社区那两栏是插件抓的。

| 页面 | 数据从哪来 | 缺了会怎样 |
|---|---|---|
| 社区 · PR / 社区 · Issue | 自己轮询 GitHub / GitCode | 配 `identities` + `watch.repos` |
| 巡检作战指挥仓 / 巡检任务详情 | 机器上已经在跑的任务系统，插件只读不写 | `fleet[]` 至少接一个：`hermes-ssh`、`jiuwenswarm-local`、`ssh-sqlite`；不接就是空板，启动日志写 `p5 ready: 0 fleet source(s)` |
| 作战 · 全景 | 目标机的工程痕迹：`~/project/report/*主控台账*.md`、`~/.omo/agent/**` | 那台机得跑着 **OMO Master Harness**（或按同一套约定落盘的编排 skill），否则只会显示「没台账」 |

两个容易踩的：探针从远端账号的 `~` 开始扫，项目挂在家目录外就一个文件都读不到；只读到 Hermes 的 `jobs.json` 时，详情页只有任务名和排期，运行记录和失败原因要 `state.db`（或 `executions.db`）加 `errors.log`。

## 文档

- 安装、依赖顺序、空板排查：<https://github.com/slamdunk111/agent-cron-dashboard/blob/main/docs/install.md>
- 五分钟打样（不用 token）：<https://github.com/slamdunk111/agent-cron-dashboard/blob/main/docs/demo.md>
- 发布流程与两条腿的发布门禁：<https://github.com/slamdunk111/agent-cron-dashboard/blob/main/docs/release.md>
- 仓库主页：<https://github.com/slamdunk111/agent-cron-dashboard>

## English

A dsh workbench plugin: community PR/issue watch, cron fleet monitoring, and a campaign view of batches run by your OMO Master Harness. The cron and campaign tabs read task systems and on-disk ledgers that already exist; the plugin does not generate them. Full dependency list and setup notes are in the repository README.

## License

MIT
