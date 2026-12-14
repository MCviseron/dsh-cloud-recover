# 兼容巡检报告

## 2026-12-14 轮（本轮）

**DSH 已升级到 0.3.0-rc.1（桌面 exe ProductVersion 0.3.0.0），本轮为升级后的真机验证。**

| | |
|---|---|
| 巡检日期 | 2026-12-14 |
| 插件版本 | 0.3.2（`/status` 实测回报） |
| DSH 版本 | **0.3.0-rc.1**（`DeepSeek Harness.exe` 的 ProductVersion = 0.3.0.0；`resources/app-update.yml` channel=stable） |
| @deepseek-ai/dsh dist-tags | latest 0.2.2-rc.5 ｜ **next 0.3.0-rc.1（本机已装）** ｜ alpha 0.3.0-alpha.1 |
| cordis | 0.3.0-rc.1 依赖 `~4.2.0`（0.2.2-rc.5 为 `~4.1.0`）；本插件 peer `*` 覆盖 |
| 结论 | **兼容，无需改代码**；Host + 前端槽位 + 关键路由均通过 |

### 逐项核对（升级后真机 + 源码对比）

| 检查项 | 本机结果 | 结论 | 动作 |
|---|---|---|---|
| 插件是否加载 | `plugin_manager`：`include:cloud-recover`，`fiberPhase: active` | 加载正常 | 无 |
| Host 路由 | `/status` 200、`/snapshots` 200、`/config` 200 | 全通 | 无 |
| 版本回报 | `/status` 返回 `plugin.version = 0.3.2` | 正确 | 无 |
| 调度器生命周期 | `recover.log` 今日多次「调度器已启动：每天 22:00」 | `ctx.effect` 清理+重建正常 | 无 |
| 上一次自动备份 | 12-13 22:00 `ok:true`、`snap-20261213-220022` | 成功 | 无 |
| 槽位 API（源码对比） | renderer 包 0.2.2 与 0.3.0 的 `inject()`×4 / `register()`×4 数量与实现一致 | 未变 | 无 |
| `SlotComponent` 类型 | 0.3.0 改为 `ReturnType<FunctionComponent>` | 仅类型放宽（编译期），运行时无影响 | 无 |
| `_register` 内部 | 0.3.0 额外传 `module: entryName(ctx)` | 新增可选字段，取不到即 undefined | 无 |
| `apply(ctx, config)` | client.js 仍为两参；cordis 4.1/4.2 的 `fiber.config` 实现逐字相同 | 未变 | 无 |
| ssh2 | 宿主 0.3.0-rc.1 未升级 ssh2；本插件仍 1.17.0 | 兼容 | 无 |
| 代码检测 | `node --check` 全通过；`check-client` 通过（2 处槽位）；63/63 测试全绿 | 通过 | 无 |

### 未完成项（需人工目视）

| 检查项 | 状态 |
|---|---|
| 侧栏「云端备份」面板视觉确认 | **未完成**——本机浏览器自动化工具无法启动（Chrome DevTools 端口/配置冲突，属环境问题）；`/api/plugins` 需配对 token。需用户在 DSH 侧栏目视确认面板存在且能打开 |

> 升级风险提示：0.3.0-rc.1 为 **rc** 版本（非稳定版）。若 DSH 自身异常，可回退 0.2.2-rc.5——本插件对两版均兼容。

## 历史：2026-12-13 轮

| | |
|---|---|
| 巡检日期 | 2026-12-13 |
| 插件版本 | 0.3.1 |
| DSH 版本 | 0.2.2-rc.5（app 与 dsh core 一致） |
| @deepseek-ai/dsh dist-tags | latest **0.2.2-rc.5** ｜ next 0.3.0-rc.1 ｜ alpha 0.3.0-alpha.1（均预发布，不跟进） |
| @deepseek-ai/cordis | 本机/宿主 **4.1.0** ｜ npm latest **4.2.0** ｜ next 4.2.0-alpha.4 |
| ssh2 | 本机 **1.17.0** ｜ latest 1.17.0 |
| 结论 | **DSH 无更新**；cordis 有新稳定版但宿主仍供 4.1.0，peer `*` 兼容、不越宿主升级；**本轮无代码改动** |

### 逐项核对

| 检查项 | 本机结果 | 结论 | 动作 |
|---|---|---|---|
| DSH 版本 | 0.2.2-rc.5 = npm latest | 无更新 | 无 |
| cordis | 宿主供 4.1.0；npm latest 4.2.0 | peer `*` 两者皆兼容；宿主未升级前不强行升 4.2.0 | 无（待宿主升级后再核对） |
| ssh2 | 1.17.0 = latest | 兼容 | 无 |
| engines.node | `^22.19.0 \|\| >=24` | 满足 | 无 |
| 侧栏槽位 | `inject("sidebar.panellist"/"main")` + `register({name,id/key,order,label:fn})`，2 处 | 形状未变 | 无 |
| Host 生命周期 / 入口导出 | `ctx.effect` 清理、`name/apply/DEFAULT_CONFIG` 导出；entry 测试真调 apply 通过 | 未变 | 无 |
| ssh2 API 面 | Client/sftp/fastPut/fastGet/readdir/stat/rename/unlink/readFile/writeFile 近期真实上传/补传均成功 | 形态未变 | 无 |
| ssh-keygen | `C:\Windows\System32\OpenSSH\ssh-keygen.exe` 存在 | 满足 | 无 |
| 路由漂移 | 代码 20 条 vs 契约 §5：**零漂移**（含 /upload、/policy、/system/restart、/job/cancel、/repair） | 一致 | 无 |
| 测试 | 63/63 全绿 | 通过 | 无 |

> 本轮按提醒边界**只做巡检+报告，未打 tag、未 npm 发布、未重启 DSH**。无需重启。

## 历史：2026-12-06 轮

| | |
|---|---|
| 巡检日期 | 2026-12-06 |
| DSH 版本 | 0.2.2-rc.5（`app.asar/package.json` 与 `app.asar/dsh/package.json` 一致） |
| @deepseek-ai/dsh dist-tags | latest **0.2.2-rc.5** ｜ next 0.2.2-rc.5 ｜ alpha 0.2.3-alpha.4 |
| @deepseek-ai/cordis | 本机 4.1.0 ｜ latest **4.1.0** ｜ next 4.2.0-alpha.3（alpha，不跟进） |
| ssh2 | 本机 **1.17.0** ｜ latest 1.17.0 |
| 结论 | **无需要跟进的版本更新**；本轮发现并修复一处文档漂移 |

## 逐项核对

| 检查项 | 本机结果 | 结论 | 动作 |
|---|---|---|---|
| DSH 版本（app / dsh core） | 0.2.2-rc.5 / 0.2.2-rc.5 | 与 npm latest 一致，无更新 | 无 |
| cordis（peerDependency `*`） | 4.1.0 = latest | 兼容 | 无 |
| ssh2（dependency `^1.17.0`） | 1.17.0 = latest | 兼容 | 无 |
| engines.node | `^22.19.0 \|\| >=24`；本机 v22.19.0 | 满足 | 无 |
| 侧栏槽位 `sidebar.panellist` / `main` | 侧栏页面在运行中的 GUI 正常渲染，注册 2 处（`scripts/check-client.mjs` 静态体检通过） | 槽位名与注册形状未变 | 无 |
| `apply(ctx, config)` 第二实参 | 宿主入口按 `apply(ctx, rawConfig)` 读取 `dshHome/dataDir/configDir`，实跑正常（`test/entry.test.mjs` 真调 apply 并通过） | 未变 | 无 |
| Host 清理钩子 `ctx.effect(() => dispose)` | 宿主启动/停止正常，调度器与 HTTP 服务随之释放 | 未变 | 无 |
| 入口导出 `name` / `apply` / `DEFAULT_CONFIG` | `test/entry.test.mjs` 断言通过 | 未变 | 无 |
| ssh2 API 实际使用面 | `Client` / `sftp()` / `fastPut` / `fastGet` / `readdir` / `stat` / `rename` / `unlink` / `readFile` / `writeFile` / `attrs` 在今日的真实上传与 repair 中全部成功执行 | 形态未变 | 无 |
| ssh-keygen 可用性 | `C:\Windows\System32\OpenSSH\ssh-keygen.exe` 存在；插件已自建 ed25519 密钥对并成功用于 SFTP | 满足 | 无 |
| 路由：代码 vs 契约 §5 | 代码 16 条；契约缺 `POST /repair` | **漂移** | 已补契约 §5 与 Job 对象字段 |
| 字段名（bytes / volatile / skipped / lastRunAt / passwordSet / legacyBlobs / kdfSalt / knownSalts / blobCacheTtlHours / temporaryBlobs / lastSweepAt / restoreActiveWindowMinutes） | 全部出现在契约中 | 一致 | 无 |
| 字段名 `aborted` | 代码在 job 对象中下发，契约未记 | **漂移** | 已在 Job 对象补 `updatedAt` / `aborted` 及语义说明 |
| `node --check`（lib/\*.js、scripts/\*.mjs） | 全部通过 | 通过 | 无 |
| `node --test "test/\*.test.mjs"` | 32 个用例全绿 | 通过 | 无 |
| `npm pack --dry-run` | 打包清单包含 docs/ 与 scripts/ | 通过 | 无 |

## 本轮改动

1. `docs/CONTRACT.md`：§5 新增 `POST /repair` 行（含请求体与 job 结果形状）、`type` 枚举加 `repair`、Job 对象加 `updatedAt` / `aborted` 与并行风险说明。
2. `CHANGELOG.md`：新增「未发布」段记录上述修复。

**未改动任何 `lib/` 代码**——本轮没有发现版本或 API 层面的不兼容。

## 备注

- 提醒里"本仓库没有 .git 与 .github"的前提已过时：现有远端 `MCviseron/dsh-cloud-recover`、CI（`ci.yml`）与 OIDC 发布流水线（`publish.yml`），npm 已发行至 0.1.11。
- 本轮按提醒要求**未打 tag、未发布**。上述文档修复若要随版本发出，建议下一个 patch 版本一并带上。
- 未执行任何 `apply` 恢复，未发起全量上传备份，未调用 `POST /remote/test`（本轮无需真机验证远端）。
