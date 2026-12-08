# Changelog

All notable changes to this repository. The format follows Keep a Changelog, and versions use SemVer.

## 未发布 — 看板交互修正（2026-12-08）

### Changed

- **GitCode 接进采集链路**：新增 `src/community/gitcode.ts`（api/v5 `private-token`，一次一个 PR 的轮询源）并在 `mountP2` 与 GitHub 源并列挂上；`seedPullRequests` 现在拿到 `identitiesConfig`，GitCode 的 `watch.repos[]` 能真正播种。实测本机板子：24 个 PR 里 16 个来自 GitCode（fmm 3、oil-gas-ops-prospect 4、agent-gateway 7、jiuwenswarm 2）。
- **拧紧 GitCode issue 覆盖范围**：仓级枚举只保留「我创建的 / 指派给我的」issue（列表行带 `user.login`/`assignees`），同一个仓里别人的 issue 不再灌进看板（实测从 370 行降到 142 行，其中 GitCode 100、GitHub 42）。
- **草稿 / 评审 / CI 三列能自证**：`是（draft）/否`、`未评审（0 条）`、`无 CI 检查`；GitCode 没有 reviews / check-runs 端点，这两格直接写「平台不提供」，并在表头下方加了一行列含义说明（草稿＝作者标了未就绪，通常不评审也不合并）。
- **协同连线图默认只看进行中**：新增「只看进行中 / 全部（含空闲）」开关，默认隐藏 idle；标题行给出「进行中 X · 空闲已隐藏 Y · 同目录重复已合并 Z」。同一机器、同一标题、同一目录的空闲会话只留最新一条；有 worker 或正在跑的会话永不合并。
- **方框说清楚是什么**：第一行会话标题、第二行「状态 · 会话自己记录的模型」、第三行「N 个子任务 · 最近活动时间」、第四行「目录」（末两段），并给 SVG 加 `viewBox`，三条泳道整体缩放不再被裁。
- **不再有「已截断」**：probe 的 `COLLAB_LEAD_CAP` 32→400、`COLLAB_WORKER_CAP` 128→400；快照侧 `collabLeads`/`collabWorkers` 同步到 400；`EVENT_LIMIT` 200→2000，且事件窗口、未渲染的 `agents` 段、按字节裁事件都不再把整个看板标成 truncation。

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
