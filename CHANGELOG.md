# Changelog

All notable changes to this repository. The format follows Keep a Changelog, and versions use SemVer.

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
