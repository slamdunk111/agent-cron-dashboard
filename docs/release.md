# 发布流程

这篇写「一个版本怎么从 main 走到 npm」，以及那条拦在中间的门禁到底验了什么、什么时候可以绕、绕了之后怎么收拾。维护者自己看，也写给以后接手的任何人。

## 一次发布长这样

1. **改版本、写 CHANGELOG**。三处 `package.json` 同步改（根、`packages/agent-cron-dashboard`、`packages/dsh-forge-gitcode`），`CHANGELOG.md` 顶部加同版本号一段，写清这版修了什么、怎么验的。版本号按 SemVer：装不上、起不来是 patch，配置/接口变更才动 minor。
2. **本地先绿**。`pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm test`，三条都过再往下。测试挂在 900 条上下，跑完不到 5 秒，没有理由跳过。
3. **出包**。`node scripts/pack-npm.mjs --pack`，产物在 `build/npm/<包名>/`。这里出什么，npm 上就发什么，不做二次加工。
4. **过门禁**。`node scripts/pack-npm.mjs --publish` 会自己先跑闸门，闸门不过 `exit 1`，一个字节都不发。手动单跑是 `node scripts/release-gate.mjs --require-mac`。
5. **发布**。闸门过了才会 `npm publish`，两个包都发，版本号对齐。令牌从 `~/.npmrc` 的 `_authToken` 取，不要写进任何仓库文件。

   发之前 `pack-npm` 会先查两件事：这个 registry 上有没有身份、这个版本号是不是已经发过。任一不过就 `exit 1`，一个包都不发——比发出去一个再 409 强。

   **registry 必须点名**，这是踩过的坑：构建机的 `~/.npmrc` 里常留着 `registry=https://registry.npmmirror.com/`，而 token 是 npmjs 签的。不点名时 `npm whoami` 直接 `ENEEDAUTH`，PUT 也会被镜像拒，两个包一个上了一个没上。脚本现在固定 `--registry=https://registry.npmjs.org/`，只在私有镜像演练时用 `NPM_REGISTRY` 覆盖。自己手敲 `npm publish` 时也别忘。
6. **打 tag、发 Release**。tag 形如 `v0.2.1`，Release 正文直接引 CHANGELOG 那一段，别另写一份。
7. **关 issue**。同号 issue 在 PR 合入后关闭（本仓习惯是一仓同号 issue + PR 双件提交）。

## 门禁：两条腿，缺一条不算过

闸门是 `scripts/release-gate.mjs`，它把**和真要发的一模一样的 tarball** 装两遍，读日志判定。纯判定函数是 `judgeGate` / `judgeMacLeg`，有单测钉着，所以规则不靠人记。

```bash
export RELEASE_GATE_HOST=<能跑 docker 的机器 ssh 别名>
export RELEASE_GATE_MAC_HOST=<一台 macOS 的 ssh 别名>       # 不给就会跳过这条腿
export RELEASE_GATE_REQUIRE_MAC=1                            # 一条腿都不想少

node scripts/release-gate.mjs --require-mac
node scripts/release-gate.mjs --dry-run                      # 只看它打算干什么
node scripts/release-gate.mjs --keep                         # 留容器，出事了进去看
```

### 腿一：Linux 干净容器

`npm pack` → 推到构建机 → `docker run node:22-bookworm-slim` → `bootstrap --demo` 装 → `dsh web` 起 60 秒 → 读三份输出。必须看到：

- 安装日志里 `- verify: dsh plugin rows in seat`
- `--dump-config` 里两个包各一行
- 启动日志里 `storage domains opened` 和 `poll platform=github`

任何一个不许出现：`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`、`ERR_MODULE_NOT_FOUND`、`Cannot find module`、`spawn gh ENOENT`、`pnpm was not found`、`missing peer`、`the agent-status probe asset is missing`、`npm error code`。

容器一律自建自删，tarball 也不留在构建机上。

### 腿二：macOS 真机

`scripts/gate-macos.sh`，由闸门推进去在目标 Mac 上跑。走一遍完整生命周期，全部塞在一个一次性根目录里（假 `$HOME`、独立 npm prefix、独立缓存），**真实 `~/.dsh` 只量不写**：

1. 用 `npm i -g --prefix` 在这台机器上装一份 `@deepseek-ai/dsh`（所以这条腿顺带验了「首次装 dsh」）。
2. `bootstrap --demo` 从 tarball 装两个包，要求 `rows=2` 且 `node_modules/<包>/index.js` 真在盘上。
3. `dsh web` 起 45 秒，要求 `storage domains opened` 与 `poll platform=github` 都在。
4. 用**装它时那个 pnpm** 卸干净，要求 `rows=0`、`node_modules` 为空。
5. 删掉整个临时根目录，要求真实 `~/.dsh` 的条目数和 mtime 一个没变，且没有残留 `dsh` 进程。

这条腿存在的理由很具体：0.2.0/0.2.1 抓到的问题全是 macOS 独有的。pnpm 11/12 把 tarball 依赖挂成 “awaiting approval”，`--dump-config` 两行在席、`node_modules/` 是空的，容器里复现不出来；`/tmp` 是 `/private/tmp` 的软链，导致脚本的入口判断永远不等、一行不打印就返回 0。只跑 Linux 容器，这两个 bug 会照样发出去。

### 判定之外的实话

- `dsh web` 不监听 HTTP 端口，所以门禁验的是**装、挂载、起、轮询**，不是页面像素。页面渲染要人眼看，别把这条腿当 UI 回归。
- 匿名访问 GitHub 只有 60 次/小时，macOS 腿的启动日志里常有一堆 `rate-limited ... HTTP 403`。这不算失败，门禁只要求轮询真的跑起来了。要看到真数据，给 `GITHUB_TOKEN`。
- macOS 腿会在这台机器上装一次 dsh（约 5 分钟，arm64 实测），不是纯读操作。它只动一次性目录，但确实会占磁盘和网络。

## 什么时候可以绕过

只有真出事的时候。`node scripts/pack-npm.mjs --publish --skip-gate` 会打一行 `WARNING: --skip-gate`，除此之外不再问第二遍。绕过之后请在 PR/Release 里写清楚为什么、哪条腿没跑、后来怎么补的——不然下一个装它的人就是替你还债的人。

`RELEASE_GATE_MAC_HOST` 不设、又没加 `RELEASE_GATE_REQUIRE_MAC=1` 时，闸门会照常跑容器那条腿，然后打一行 `macOS leg SKIPPED`。自己搭 CI 的 Fork 可以这样用；本仓发版不许。

## 发坏了怎么办

- **能改就别删**：`npm deprecate <包>@<版本> "原因，升到 x.y.z"`，然后把修复发成 patch 版。npm 的 unpublish 只在发布 72 小时内、且没有别的包依赖它时才好使。
- **装了坏包的人**：升级到新版本即可；`dsh plugin --profile <p> remove <包>` 之后的清理见 `docs/install.md` 的「卸干净」。
- **市场索引**：`market/index.json` 里 `source.commit` 指向的是具体提交，发新版记得同步，否则页面上「查看源码」会指到旧版本。
