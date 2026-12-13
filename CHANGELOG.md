# Changelog

All notable changes to this repository. The format follows Keep a Changelog, and versions use SemVer.

## 未发布

- **发布后回读别被 404 吓到**。0.2.3 发布时两个包其实都上去了，回读却在第一次 404 上直接报错退出，看着像发失败。npm 刚 publish 完要几分钟才查得到，现在改成轮询：最多 10 次、每次隔 30 秒，等待过程打印出来，真超时了再说。

## 0.2.3 — 2026-12-13

又是只动文档的一版。0.2.2 的包能装，但 npm 页面上那份说明还是老的，有人装完发现页面全空，不知道缺什么。这次把依赖写进包内 README，跟着包走。

### Fixed

- **包内 README 开头补依赖前置**。先讲明白这个插件自己不产数据：定时任务栏要有 Hermes 在跑（或等价的 `jiuwenswarm-local` / `ssh-sqlite`），作战 · 全景要有 OMO Master Harness 落主控台账和 `.omo`，只有社区那两栏是插件自己去 GitHub / GitCode 拉的。缺哪块就少哪栏，不报错，是空的。原来那张「装完还是空的」表格并进这一节，不再重复讲两遍。

- **发完回读**。`pack-npm --publish` 以前发完就收工，0.2.2 就是这么「发布成功」的——仓库换了 README，包里还是旧的，npm 页面一直没变。现在发布之后会把 registry 上那个 tarball 重新拉下来，跟刚打的包比 README 的 sha256，不一致直接报错退出，别等用户打开才发现。

## 0.2.2 — 2026-12-12

只动文档和版本号，代码没改。0.2.1 的包里入口、探针、pnpm 那些都修好了，但 npm 页面上的说明还是旧的，等于修好了没人知道。

### Fixed

- **主包 README 换掉**。原来那份是 P0–P7 的开发笔记（「P2-P7 逐节补齐采集、分析、通知与 UI」），npm 用户打开只看到内部进度，不知道这插件能干什么、装完为什么没数据。现在从定位、安装、最小配置讲到三块数据各自的来源，写清定时任务栏不接源就是空、作战全景得目标机跑着 OMO Master Harness 并落主控台账和 `.omo`，探针又只从远端 `~` 扫。
- **forge 包 README 里那句「npm tarball 无法加载」删了**。0.2.1 起 npm 包就是构建好的 `index.js`，那句话已经过期，会把人劝去走本地构建。安装段改成直接 `dsh plugin add dsh-forge-gitcode`。
- 两个包的 README 都补了 pnpm 11/12 会挂 tarball 审批的提醒，和「凭据只写环境变量名」这条。

## 0.2.1 — 2026-12-12

0.2.0 上线前审视的整改。两件实事：npm 那版之前装不上（入口是 `.ts`），包里也没带探针；外加清掉仓库里的主机名和个人账号。

### Added

- `scripts/gate-macos.sh` + 闸门的第二条腿：发布前在一台真 Mac 上把同批 tarball 装一遍（一次性 `$HOME`、独立 npm prefix、独立缓存），起 web、按装它时那个 pnpm 卸干净，再核对真实 `~/.dsh` 条目数与 mtime 没动。`pack-npm --publish` 现在要求两条腿都过，缺一条就 `exit 1`。pnpm 11/12 装出空壳、`/tmp` 软链让脚本静默退出这类 bug 只有这条腿抓得到，Linux 容器复现不了。
- `docs/release.md`：从改版本号到打 tag 的完整流程、两条腿各验什么、判定规则为什么长这样、`--skip-gate` 什么时候才配用、发坏了怎么回滚。README 中英文都指过去了。

- `scripts/release-gate.mjs`：发布前的闸门。把 `npm pack` 出来的 tarball 拷进远程构建机上的干净容器，`bootstrap --demo` 真装、`dsh web` 起一分钟，然后按日志判定：`- verify: dsh plugin rows in seat`、两行 `--dump-config`、`storage domains opened`、`poll platform=github` 必须在；`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` / `spawn gh ENOENT` / `missing peer` / 探针缺失 / `npm error code` 任何一条出现即失败。`pack-npm.mjs --publish` 已经接上，闸门不过就不发。
- `scripts/bootstrap.mjs`：一条命令按固定顺序装好 Node 之外的三个东西（pnpm → dsh 平台 → profile → 两个包 → 配置 → 自检）。支持 `npm` / `tarball:<目录>` / `dir:<构建目录>` 三种来源，`--demo` 写一份不带 token 的最小配置，`--dry-run` 只打印计划。
- `--demo` 的默认身份与仓库换成「本项目自己的公开仓 + 仓库作者」：播种只认这个身份开的 open PR，换别的账号会永远是 0 行，README / `docs/demo.md` 里把这一点和「本仓 12 个 PR 全合了所以 open 是 0」写清楚了。
- `scripts/pack-npm.mjs`：从 `build/` 产出可发布目录，`--pack` / `--publish` 两档。
- `docs/install.md`、`docs/demo.md` 与两张示意图（安装顺序、工作台结构）。前者给依赖表、七步顺序、每步的确认办法和「空板子」日志对照表；后者是从干净机器到看见数据的走查，附真实启动日志。
- 6 个用例把这一轮的行为钉住：安装顺序、tarball 选择、发布清单形状、hermes 默认路径跟随 `$HOME`、`profileRoot` 必填、作战全景只按名字排序；另加一条仓库卫生用例 `test/no-personal-data.test.ts`，扫全树找真实凭据、作者机器名、家目录与账号，命中即红。

### Fixed

- **pnpm 11/12 装出来的 profile 是半条命**。它把 tarball 依赖挂在 “awaiting approval”，`--dump-config` 两行都在席，`node_modules/` 却是空的，`dsh web` 起不来（`Cannot find module .../index.js`）。macOS + pnpm 12.18.0 实测复现。现在检测到 pnpm 11+ 就在 `~/.dsh/.tools/pnpm10` 旁装一套 pnpm 10 并让 profile 走它；装完再核对 `node_modules/<name>/index.js` 是否真在盘上。
- **闸门自己先死了一回：只把 `bootstrap.mjs` 拷进容器，漏了它 `import` 的 `is-main.mjs`**。第一次在远程构建机上真跑就是 `Cannot find module '/opt/tools/is-main.mjs'`。现在 `toolsetFor()` 顺着相对 `import` 递归收齐整套脚本再拷，容器缺哪个都跑不起来之前先在这里报。
- **装得上、卸不掉**。profile 是用钉住的 pnpm 10 装的，用户拿 pnpm 12 跑 `dsh plugin remove` 会撞 `node_modules was installed with a different major version of pnpm`，包删不掉、行还在席上（macOS 实测）。bootstrap 装完最后一行现在直接打出带 PATH 的卸载命令，`docs/install.md` 也补了「卸干净」一节和两条确认命令。
- **从 `/tmp` 这类软链路径启动脚本会静默退出 0**。macOS 的 `/tmp` 是 `/private/tmp` 的软链，`resolve(argv[1]) === fileURLToPath(import.meta.url)` 永远不等，`bootstrap.mjs` 一行不打印就返回 0。改成两侧 `realpath` 比较（`scripts/is-main.mjs`），并加一条软链启动的用例。
- **干净机器不再需要 `gh` CLI**。PR 详情以前没有 token 就走 `gh api`，容器 / 新机器上逐条打 `unavailable: spawn gh ENOENT`，PR 页整块降级。现在统一走 HTTPS（`fetchGithubRunner(token?)`），token 可选、匿名也能跑。
- **评论翻页不再把「评论被删」当平台故障**。`comments` 计数过期时最后一页是空的，旧代码直接判 `unavailable`，一个 issue 就能让整轮 `poll ok=false`。现在退一页重读，仍空就记「没有最后一条」，不编造、不标红。
- **npm 包改为发布构建产物**（`main: ./index.js`）。0.2.0 是 `./src/index.ts`，dsh 加载器 `import()` 时 Node 22 拒绝在 `node_modules` 里剥类型（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），`dsh plugin add` 必失败。产物统一由 `node scripts/pack-npm.mjs` 从 `build/` 出，和 `install_bundle` 用同一份 esbuild 结果。
- **npm 包带上 `assets/agent_status_probe.py`**。之前 `files` 里没有 `assets/**`，装上之后 `probeScriptOf()` 读不到脚本，`agent-status-ssh` 那条源被静默跳过，协同连线 / 作战全景整块是空的，只留一行日志。全新容器实测：装着 assets 时 `p5 ready: 1 fleet source(s)`，把 assets 移走立刻变 `p9: the agent-status probe asset is missing` + 0 源。
- 包内补 `config.schema.json` 与 `LICENSE`。之前包 README 让人看仓根 `contracts/config.schema.json`，而 npm 用户手里没有这个文件。
- `HERMES_DEFAULTS` 从 `/root/.hermes/...` 改成 `~/.hermes/...`：原来假定 hermes 以 root 装在 `/root`，hermes 装在 `$HOME` 下的机器直接报错。root 部署的机器显式填 `ssh.dbPath` 即可。
- `makeGitCodeWatchSource` 的 `profileRoot` 改成必填，不再默认 `~/.dsh/profiles/dsh-workbench-dev`（写死的个人 profile 名）。
- 两包 `repository.url` 少了 `slamdunk111`（写成 `github.com/nawenyu/...`），npm 页面点进仓库会 404；`market/index.json` 里 icon 的 raw 地址同理。
- `test/main-control.test.ts` 的 `row()` 返回类型对不上 `CollabRow`，`pnpm typecheck` 一直挂
- **发布可能只发出去一半**。构建机 `~/.npmrc` 里是 npmmirror，token 却是 npmjs 签的：不点名 registry 时 `npm whoami` 直接 `ENEEDAUTH`，PUT 被镜像拒，两个包里前一个发出去、后一个没发。现在 `pack-npm --publish` 固定 `--registry=https://registry.npmjs.org/`，发之前先查身份和版本号是否已在，任一不过就一个包都不发。 6 个错，现在 0。

### Changed
- `scripts/bootstrap.mjs` 新装 pnpm 时钉 `pnpm@10`（实测版本）；已装 12+ 会先提醒一句 `pnpm approve` 的事，而不是让人对着 "Packages awaiting approval" 猜是不是装挂了。
- 两个包的 `peerDependencies` 标成 `optional`：`@deepseek-ai/*` 由 dsh 平台在运行时提供，pnpm 原来会刷四行 `missing peer`，看着像缺依赖。


- 作战全景的泳道排序不再硬编码机器名，改成按名字排；机器名归装机方，代码里不预设。
- 仓库侧脱敏：fixtures / 测试 / ADR / 脚本里的真实机器名、家目录路径、个人账号统一换成 `node-a`..`node-d` / `/home/user` / `octocat`；fixture 里那条按机器名编码的事件键用编码器重算，回归锁仍然逐字节对得上。`test/no-personal-data.test.ts` 把这条规矩落成了用例。
- README（zh / en / 包内）重写安装章节：补 Node 22、`@deepseek-ai/dsh`、pnpm 三个前置，给 npm / tarball / 源码仓三条路，写清"装上只是挂载，配置空的就空板子"，并附一份最小可跑配置。

### Verified

- 全新容器（`node:22-bookworm-slim`，另起一台干净机器）：`npm i -g @deepseek-ai/dsh pnpm` → 两个 tarball `dsh plugin add` → `--dump-config` 两行在席 → 冷启动 `workbench: storage domains opened (11)`、`p5 ready: 1 fleet source(s)`，GitHub 轮询真实打到 API（`poll platform=github ok=true considered=5`）。
- 本机 `pnpm test` 873 用例全绿（54 个文件），`pnpm typecheck` 0 错，`pnpm build` 与 `pack-npm --pack` 通过。

## 0.2.0 — 2026-12-11

0.1.0 之后的 87 个提交，三条主线：社区看板（PR / Issue 双页签、GitCode 源、按仓筛选）、巡检页（源健康 + 协同连线树 + 错误台账）、作战全景（读 `.omo` 台账画六步执行纪律）。下面是这一版落地的内容。

### Added

- **PR 表单列仓库名 + 按仓筛选**（#11）：编号列只放编号（`GC #1262`、`GH #9`），仓库单独一列；平台和状态之间加「仓库」下拉，选项按当前采集到的 PR 现算，`filters.prRepo` 不传即全部。
- **作战全景**：读 `.omo` 的 plan / review.json / evidence 与主控台账，把六步执行纪律画成一张 SVG 状态机；每台机器一行、一条泳道一个批，步数按连续产物算，缺步如实标「没留记录」；轻/重派单按台账区分，跑超预算的步标红但不催。
- **协同连线图改纵向树**：每台机器一整行，主控在上、worker 用 `├ / └` 往下展开；默认只看进行中，同机器同标题同目录的空闲会话只留最新一条。
- **社区看板拆成 PR / Issue 两个页签**，各自带平台与状态过滤，默认「待修」；各加两张饼（仓库分布 + 状态构成）。
- **GitCode 接进采集链路**：新增 `src/community/gitcode.ts`（api/v5 `private-token` 轮询源），与 GitHub 源并列挂载；issue 只收「我创建的 / 指派给我的」。
- **巡检任务详情**页签：任务表带源 / 状态 / 关键词过滤与命中计数；会话状态翻成人话（`waiting_human` → 等人回话 等）。

### Fixed

- probe 小会话文件只读前 8KB，已结束会话一直显示「运行中」；首条 user 消息超 8KB 被截断，`origin` / `firstPrompt` 一直是 null。
- 会话明细补「起始 / 最近」两列并含空闲会话；状态色走主题 token，深色模式下不再黑字黑底。
- `COLLAB_LEAD_CAP` / `COLLAB_WORKER_CAP` 32 / 128 → 400，`EVENT_LIMIT` 200 → 2000，不再把整块看板标成 truncation。

### 0.2.0 之前那批明细（2026-12-08）

### Changed

- **GitCode 接进采集链路**：新增 `src/community/gitcode.ts`（api/v5 `private-token`，一次一个 PR 的轮询源）并在 `mountP2` 与 GitHub 源并列挂上；`seedPullRequests` 现在拿到 `identitiesConfig`，GitCode 的 `watch.repos[]` 能真正播种。实测本机板子：24 个 PR 里 16 个来自 GitCode（fmm 3、oil-gas-ops-prospect 4、agent-gateway 7、jiuwenswarm 2）。
- **拧紧 GitCode issue 覆盖范围**：仓级枚举只保留「我创建的 / 指派给我的」issue（列表行带 `user.login`/`assignees`），同一个仓里别人的 issue 不再灌进看板（实测从 370 行降到 142 行，其中 GitCode 100、GitHub 42）。
- **草稿 / 评审 / CI 三列能自证**：`是（draft）/否`、`未评审（0 条）`、`无 CI 检查`；GitCode 没有 reviews / check-runs 端点，这两格直接写「平台不提供」，并在表头下方加了一行列含义说明（草稿＝作者标了未就绪，通常不评审也不合并）。
- **协同连线图默认只看进行中**：新增「只看进行中 / 全部（含空闲）」开关，默认隐藏 idle；标题行给出「进行中 X · 空闲已隐藏 Y · 同目录重复已合并 Z」。同一机器、同一标题、同一目录的空闲会话只留最新一条；有 worker 或正在跑的会话永不合并。
- **方框说清楚是什么**：第一行会话标题、第二行「状态 · 会话自己记录的模型」、第三行「N 个子任务 · 最近活动时间」、第四行「目录」（末两段），并给 SVG 加 `viewBox`，三条泳道整体缩放不再被裁。
- **不再有「已截断」**：probe 的 `COLLAB_LEAD_CAP` 32→400、`COLLAB_WORKER_CAP` 128→400；快照侧 `collabLeads`/`collabWorkers` 同步到 400；`EVENT_LIMIT` 200→2000，且事件窗口、未渲染的 `agents` 段、按字节裁事件都不再把整个看板标成 truncation。

### 本轮（同日第二批）：树状连线 + 饼图 + 会话来源

- **协同连线图改成纵向树**：彻底去掉横向 SVG 泳道，改成 HTML 区块——每台机器占一整行、从上到下排（主机再多也不会挤在一行）；主控卡片在上，子任务在主控下面的竖干上用 `├ / └` 一行一个往下展开，不再有斜线交叉和密密麻麻的连线。
- **颜色图例逐条写清楚**：绿＝运行中、蓝＝已完成（终态 completed）、红＝出错（worker 终态 error/failed，卡片上的「结束」就是失败时刻，原因在会话日志里）、灰＝空闲/未知；图例本身就在图上方。
- **会话来源可说清**：probe 现在多带两个字段 `origin`（`inputSource`：interactive＝人手动开的）与 `firstPrompt`（首句，160 字截断），卡片和「会话明细」都显示「谁起的 · 首句」；明细表还补了「起始 / 最近」两列，并包含空闲会话（进行中在前），所以「Mac mini 那个 /tmp 会话是什么、谁起的、几点开的」可以直接照着念。
- **probe 两个真 bug**：① 小会话文件（< head+tail）原先只读前 8KB，尾部的 `session-lifecycle: done` 读不到，已经结束的会话会一直显示「运行中」；现在小文件整份读进两个窗口。② 首条 user 消息常超过 8KB 被截断，`origin`/`firstPrompt` 一直是 null；head 窗口提到 64KB。
- **PR / Issue 各加两张饼**：PR 页 `PR 仓库分布`（每仓多少个，含百分比，>8 个仓折叠成「其他」）+ `PR 状态构成`（待修 / 已合并 / 已关闭）；Issue 页同样两张（仓库分布 + open/closed）。饼按「已采集到的全部数据」统计，不受表格过滤影响，图例带具体数字。
- **PR 已关闭数量真的去捞了**：`seedPullRequests` 每仓额外读最多 2 页 `state=closed`，把「我创建的」已关闭/已合并 PR 作为**只计数、不轮询**的行写进 `workbench_snapshot_pr`，所以状态饼有分母，又不会为已关闭 PR 每轮多打请求。实测：54 个 PR ＝ 待修 22 / 已合并 8 / 已关闭 24。

### Added

- `test/gitcode-provider.test.ts`（10 例）、`test/ui-collab-scope.test.ts`（10 例）：覆盖 GitCode 载荷投影、401 停轮、merged 停轮、只看进行中、同目录去重、有 worker 不合并、目录尾段。

- 社区看板拆成两个独立页签：`社区 · PR` 与 `社区 · Issue`，各自带自己的平台/状态过滤条；原先把两个状态下拉并排放在两表之上，筛「待修」却看到「已关闭」是布局与状态串台造成的误读。
- 两个社区页签默认状态为「待修」（open）：首屏只显示欠着的活，已合并/已关闭改下拉才出。
- `巡检` 页签改名 `巡检作战指挥仓`，只留「源健康 + 协同连线图 + 错误台账」；任务表迁出。
- 新增 `巡检任务详情` 页签：任务表带源/状态/关键词三个过滤与命中计数。

### Added

- 源健康一行说明：延迟＝本轮拉取全链路耗时；最近拉取＝该源最近一次上报时间；连续失败＝连续失败轮数。
- 协同连线图说明与主控节点上的子任务数：连线＝主控派生了 worker，无连线＝该主控当前无子任务（节点第二行直写「无子任务」）。
- 表头列宽与横向滚动容器：窄面板下表格不再被压成二十来像素一列。

### Fixed

- PR 表与 Issue 表列错位（表头少「平台」列，导致可合并性/评审/CI/最近事件整列右移一格，`无/mergeable/none/none` 全串位）；任务表同样少一列。现表头与单元格逐列对齐，平台并入「仓 / 编号」（`GH owner/repo#12`）。
- 可合并性/评审/CI 三列改为本地化词（可合并/有冲突/已批准/要求修改/成功/失败…），不再原样吐 `mergeable`/`none`。

## v0.1.0 — 2026-12-05

首个可评审的 0.1.0 版本（P0–P8 面），双包 `agent-cron-dashboard` 与 `dsh-forge-gitcode` 同版。

### Added

- 冻结契约：`contracts/`（fleet-source / events / records / forge-provider / config.schema.json + ADR P0-3/P0-4）。
- 主 bundle：配置校验、七个存储域、`workbench` 行与可 inspect 服务骨架。
- 社区监控：GitHub `search/issues` ＋ GitCode `/user/issues` 轮询、快照 diff、PR 监控、种子摘要（P2/P3）。
- fleet 巡检：多源采集（SSH／本地 sqlite／jiuwenswarm）、失败指纹、等级评估、resolver 建议（P4/P5）。
- 错误分析闭环：codec 安全事件键（`k2` 前缀全字符集可逆，保留旧键解码）、分析记录与解决步骤台账（P6）。
- Web 工作台页：巡检看板（light/dark 同页判据）、Issue/PR 表与日摘要（P7）。
- 发布资产：根 `LICENSE`（MIT）与双包 LICENSE 副本、`market/index.json`（格式 1）、`README-en.md`、`CHANGELOG.md`、publish 预检单与已知限制清单（P8/S2）。
- 门件：`scripts/p8-market-index-check.mjs`（全局树 `parseMarketIndex` 实锚＋负例自检）、`scripts/p8-gate-check.mjs`（G1/G2 判词）、`scripts/p8-evidence-summary.mjs`（evidence JSON）。

### Fixed

- 暗色取证：同页先 light 后 dark 取图顺序修正（`scripts/p7b-cdp.mjs --plan p8-dark`），两图 md5 相异。
- locale：四侧（`client/messages.ts` zh/en＋`locale/{zh,en}.json`）补齐 `state.ok`，键集逐键相等，缺键回落保留。
- 事件键：两个裸竖线写入点统一接 codec；大写与特殊字符 `subjectKey` 写入-读取往返；基线旧键解码四段不变（fixture 锁定）。
- 工具 schema：三处 `output.schema` 的 `required: true` 改为属性名数组，修复新 build 宿主 `JsonSchemaError` 必崩。

### Known issues

- npm tarball（TS 源形）在干净 profile 中不可加载（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），发布形态待 owner D-06 裁定；安装请用 `build/packages` bundle 形。详见 `.omo/evidence/p8-master/p8-repo-form-factor.md`。
- GitCode provider 的 CI/线程/审批判定边界见 `packages/dsh-forge-gitcode/README.md`「已知限制」。
