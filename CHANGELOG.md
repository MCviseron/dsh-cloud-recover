# Changelog

本项目的所有重要变更都记录在这里。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.3.6] — 2026-12-27

### Changed（纯文档）

- 2026-12-27 兼容巡检：本机 DSH 0.3.0-rc.4（asar 读取），上游 latest 0.3.0-rc.5 / next 0.4.0-rc.1。
  - slots / renderer 在 rc.4、rc.5、0.4.0-rc.1 三版的运行时代码逐字节相同；renderer 仅一处注释变化；
  - cordis rc.5 仍 ~4.2.1（同 rc.4）；0.4.0-rc.1 升 ~4.3.0 但关键 API 仍在（未装未证）；
  - ssh2 仍 1.17.0（latest 2.0.0），未升；路由 20 条零漂移；66/66 测试全绿。
- 无代码改动。

### 回归

- 纯文档，无代码变更；66 项测试全绿。

## [0.3.5] — 2026-12-20

### Fixed

- **云端列表幽灵快照**：旧版旁路文件 `<id>.meta.json` 在对应清单被清理后残留，`listManifests()` 把没有 `.json` 清单的 meta 也当作快照列出（云端因此显示 17 条而真实清单只有 16 份）。现只列出存在对应 `.json` 清单的 meta。
- **`deleteSnapshot` 未删旧格式旁路**：现在同时 unlink `<id>.json`、`<id>.meta` 与 `<id>.meta.json`，删除老快照不再留下孤儿。
- 已清理远端现存的孤儿 `snap-20261204-013534.meta.json`：云端从 17 行恢复为 16 份真实快照（15 保留 + 1 份 30 分钟宽限内的新快照）。

### 回归

- 新增 `test/transport-meta.test.mjs`（3 条）：孤儿 meta 不列出；legacy meta + 清单只列一行；`deleteSnapshot` 删三种文件。测试 63 → 66 全绿。

## [0.3.4] — 2026-12-20

### Changed（纯文档）

- 2026-12-20 兼容巡检：本机 DSH 0.3.0-rc.1，上游 latest/next 已到 0.3.0-rc.4。
  - dsh-client-ui-slots / dsh-client-ui-renderer 在 rc.1 与 rc.4 之间 lib 逐字节一致 → 槽位 API 无变化；
  - cordis ~4.2.0→~4.2.1 包内实现一致；schemastery ~3.20.0→~3.20.1（patch，peer * 兼容）；
  - ssh2 2.0.0 已发布（major），我们用的 fastPut/fastGet/readdir/stat/isDirectory/sftp/Client 均保留，本轮不升；
  - 路由零漂移；63/63 测试全绿；npm pack 36 文件。
- 无代码改动。

### 回归

- 纯文档，无代码变更；63 项测试全绿。

## [0.3.3] — 2026-12-14

### Changed（纯文档）

- 记录 **DSH 升级至 0.3.0-rc.1 后的真机兼容验证**（无代码改动）：
  - 插件加载正常（plugin_manager：include:cloud-recover，fiberPhase=active）；
  - Host 路由 /status、/snapshots、/config 均 200，/status 回报 plugin.version=0.3.2；
  - 调度器生命周期正常（ctx.effect 清理+重建），12-13 22:00 自动备份 ok:true；
  - 源码对比确认槽位 API（inject/register/apply(ctx,config)）与 cordis 4.1→4.2 插件调用机制均未变；
  - 63/63 测试全绿，node --check 与 check-client 通过。
- 遗留待办：侧栏面板视觉确认需人工目视（本机浏览器自动化工具不可用）。

### 回归

- 纯文档，无代码变更；63 项测试全绿。

## [0.3.2] — 2026-12-13

### Changed（纯文档 / 约定）

- 纳入 2026-12-13 兼容巡检报告（DSH 0.2.2-rc.5 无更新、cordis 宿主 4.1.0 不越级升、零路由漂移、63 测试全绿）。此前该报告只推了 main 未发版，导致 npm 0.3.1 包内 docs 与仓库 main 不一致；本版补齐对齐。
- `docs/WORKFLOW.md` 新增约定：**随包文档的改动必须随一个 patch 版本发布**，不留无版本的 doc commit 在 main。

### 回归

- 纯文档，无代码变更；63 项测试全绿。

## [0.3.1] — 2026-12-10

### Added

- **补传的 GUI 入口**（补齐 0.3.0 功能）：侧栏快照表中，本地「仅本地」（未上传）的快照行新增「补传」按钮，走 `POST /upload`；启动后进度在概览显示，job 完成时列表自动刷新并在列表区提示「补传完成/失败」。此前 0.3.0 只有 CLI 与路由，缺 GUI。

### 回归

- `check-client` 通过；63 项测试全绿（纯前端新增，无 Host 逻辑变更）。

## [0.3.0] — 2026-12-10

### Added

- **上传断网自动重试**：新增 `uploadRetries`（默认 3，0–10）与 `uploadRetryDelayMs`（默认 5000，1000–120000），指数退避。仅对瞬时网络错误（ENETUNREACH/ECONNRESET/ETIMEDOUT/SFTP 中断等）重试；认证/口令错不重试。重试幂等：内容寻址跳过已传 blob、清单 .part+rename 不留半成品。`backup`（含自动备份）与补传都走它。
- **补传已有本地快照**：`engine.startUpload` + `POST /upload { id }` + CLI `upload --id <快照>`。读本地清单 → 带重试上传缺失 blob → 写云端清单与 meta → 把本地清单标记已上传。用于"本地有、云端漏清单"的那天（如 12-09 上传断网）。本地无该快照返回 404。

### Changed

- `uploadSnapshot` 改用 `effectivePassphrase`（尊重 `encryption.passphraseEnv` 环境变量口令），与恢复路径一致。

### 回归

- 测试 58 → 63：重试分类（瞬时 vs 认证）、退避序列 1s/2s、重试耗尽放弃、认证错不重试；补传成功并标记 uploaded；未知 id 404。

## [0.2.6] — 2026-12-10

### Fixed

- **自动备份失败被记成成功**：`runScheduledBackup` 原先不管 job 成败都 `resolve(job.result ?? null)`；上传断网（如 12-09 22:07 的 `connect ENETUNREACH`）时 job.result 为 null，调度器 `tick` 遂记 `ok:true, snapshot:null`，失败被伪装成成功、且 catch-up 误以为当天已完成不再重试。现改为：job `failed` → reject（带 job.error）、`done` → resolve、超时/丢失 → reject；调度器据此记 `ok:false` + 错误原因。

### 说明（12-09 那次失败的真相）

- 本地快照 `snap-20261209-220058` **成功**（11957 文件），数据安全；失败发生在**云端上传**（22:07 网络不可达 ENETUNREACH）。
- 因上传在写云端清单之前中断，**云端缺 12-09 这份清单**；下次成功备份会上传其 blobs（内容共享），但 12-09 清单本身仍需一次成功上传才会出现在云端。

### 回归

- 测试 +2：`runScheduledBackup rejects when the backup job fails`、`scheduler records ok:false on failure and ok:true with snapshot on success`。

## [0.2.5] — 2026-12-08

### Fixed

- **0.2.4 的 CLI 退出测试在 Linux CI 上失败**：spawn 测试用 Windows 专用的 `.pathname.replace(/^\//,'')` 解析脚本路径，Linux 上算错路径导致 Test 步骤红、publish 被门禁拦下（0.2.4 因此未进 npm）。改用跨平台的 `fileURLToPath`。CLI 退出修复本身（0.2.4）不变。

### 回归

- 56 项测试在 Windows 本地全绿；路径解析改为跨平台，Linux CI 应同样通过。

## [0.2.4] — 2026-12-08

### Fixed

- **CLI 跑完不退出**（`list` 之后光标卡住、要 Ctrl+C）：list / knownSalts 等会留下共享 SSH 连接，开着的 socket 与 keepalive 定时器吊住事件循环。现在 `main()` 收尾在 `.finally()` 里 `closeSharedTransport()` 并按已设退出码显式 `process.exit`（留一个 tick 让 stdout flush）。实测 `list` 3 秒退出、退出码 0。

### Changed（文档）

- `docs/RESTORE.md` §5.2 **取消"用 DSH 自带 Electron-node / pnpm / dsh-runtimes node"的推荐**，改为"装官方 Node.js（安装包自带 npm）+ `npm install --omit=dev`"——更省事可靠；§5.3 / §5.4 的 `<NODE>` 占位符全部换成 `node`。

### 回归

- 测试 54 → 56：CLI 退出 wiring 静态断言（finally + closeSharedTransport + process.exit）+ 真实 spawn `list` 确认进程在 20 秒内终止。

## [0.2.3] — 2026-12-08

### Changed（纯文档）

- `docs/RESTORE.md` §5.2 补「依赖（ssh2）与没有 npm」一节（回应"VM 没装 npm"）：
  - CLI **硬依赖 ssh2**（transport.js 顶层 import），任何命令——含纯本地操作——都需 `node_modules/ssh2` 存在；
  - **DSH 不带 npm，但带 pnpm**（实测 11.28.5，可经 Electron-node 跑 `install --prod`）；通常 DSH 已装好依赖，直接跑即可，无需 npm；
  - 离线可整机拷贝 `<PLUGIN>` + node_modules（ssh2 核心纯 JS，可选原生 cpu-features 为 try/catch 回退，本机未装它仍正常）。
- §5.4 第 1 步加依赖检查；§5.2 ④「完全无 node」回退措辞改为不假设 npm。

### 回归

- 纯文档改动，无代码变更；54 项测试仍全绿。

## [0.2.2] — 2026-12-08

### Changed（纯文档）

- **重写 `docs/RESTORE.md` §5「路径 B：CLI」**：原来只列 3 个命令、且"参数以 --help 为准"含糊带过；现扩为完整的灾难恢复指南——
  - 5.1 插件目录与相关文件的定位方式与分平台具体路径（含 config.json / 快照 / blob / 密钥 / 日志 / 回收目录 / 云端布局）；
  - 5.2 用哪个 node 跑：系统 node、**DSH 桌面端自带 Electron 以 `ELECTRON_RUN_AS_NODE=1` 当 node（已实测 v24.21.0）**、dsh-runtimes 备选、完全无 node 的可行路径；
  - 5.3 全部 8 个命令逐条（作用 / 参数与取值 / 默认行为 / 输出含义 / 可复制示例）；
  - 5.4 从零到恢复成功的完整顺序（含 config.json 丢失时手工重建）；
  - 5.5 命令缺口与提议（凭据覆盖 / status / delete / --no-restart 等，属功能新增，待同意）；
  - 5.6 CLI 注意事项（--home 安全恢复、自动重启、凭据来源、退出码）。
- 修正 §2 / §4 的省略式引用，指向 §5 的具体命令；macOS 路径按代码（homedir()/.dsh）写准。
- 如实标注：`--acknowledge-active` 自 0.1.14 起非必需（内置 help 文本"409"措辞过时）；自动重启仅 Windows。

### 回归

- 纯文档改动，无代码变更；54 项测试仍全绿。

## [0.2.1] — 2026-12-08

### Fixed

- **快照列表折叠不生效**：0.2.0 里 `snapshotTable` 算出了 `visible`，却仍然渲染 `rows`——按钮文案会变，行数不变。现在渲染 `visible`，并补一条静态回归测试守住这个错位。

### Changed

- **GitHub Release 改为 CI 自动创建**：`publish.yml` 在"npm 校验通过"之后从 `CHANGELOG.md` 提取该版本段落并 `gh release create`（已存在则跳过）；`permissions` 增加 `contents: write`。本地 `gh` 仅作为断网/补录历史版本的兜底。
- 第 7 步同步改写：`docs/WORKFLOW.md` 与 `AGENT.md` 不再要求人工执行 gh 发布，原有 npm 发布链路（trustpublish）保持不变。

### 回归

- 测试 53 → 54：新增 `the table renders the visible rows, not the full list`（对 `snapshotTable` 的静态断言：必须 `visible.map`、不得 `rows.map`、空态也用 `visible.length`）。

## [0.2.0] — 2026-12-08

### Added

- **快照列表折叠**：本地与云端两处列表默认收起，只显示最新 2 条（最新在前）；标题右侧的「展开全部 N 条 / 收起」按钮各自控制各自的列表；快照不足 2 条时按实际数量显示，不报错、不留空位。
- 纯展示逻辑 `snapshotVisibleRows` 带 `__TESTABLE_START__/__TESTABLE_END__` 标记，node 测试从源码提取执行——测的是真正发布的那段代码。

### 回归

- 测试 48 → 53：收起态只显示最新 2 条且最新在前、输入乱序也按时间排、展开态显示全部、少于 2 条与空数组与 null 都不抛错、输入数组不被排序污染。

## [0.1.19] — 2026-12-08

**修复：带上传的备份必然崩溃**。0.1.16 把云端保留策略接进上传流程时，cloudPruneOptions 的**使用**写进了 uploadSnapshot，**参数**却加在了 createSnapshot 的签名上——每次带上传的备份都在云端清理步骤抛 ReferenceError，其后的云端清单日志、本地清理全部跑不到。

### 影响

- 12-07 22:00 的自动备份即中招：快照本体、blob 上传、云端清单都成功了，但任务被标记为失败，**本地清理没执行**（这就是 localRetention=3 却出现 4 份本地快照的原因）。
- 数据没有丢失；下一次备份成功后清理会自动回到保留条数。

### Fixed

- cloudPruneOptions 参数移到真正使用它的 uploadSnapshot 签名上，并由 createSnapshot 转发。

### 回归

- 测试 47 → 48：a backup with upload runs the cloud prune step instead of crashing——之前所有测试都跑在 uploadEnabled: false 上，这条补上了带上传备份的路径。

## [0.1.18] — 2026-12-07

侧栏首屏加载慢的修复：实测冷启动 `/status` 要 4.9 秒（SSH 握手），热了之后每次开页面仍要 ~2 秒（列云端快照 ~880ms + 读策略 ~250ms）。

### Fixed

- **云端快照列表加 30 秒缓存**：`/snapshots` 的 cloud 部分不再每次都走一串 SFTP 往返。
- **云端策略读取加 30 秒缓存**：`/policy` 与 `/status.policy` 共享同一份缓存。
- **缓存作废点**：上传完成、删除快照、修改策略、修复任务——任一发生立即作废，侧栏 30 秒内仍能看到最新状态。
- **前端首屏并行**：`/policy` 不再排在 `/status` `/snapshots` 之后串行等待，与它们同批发出（`/config` 仍需 `/status` 做种子）。

### 不变

- 冷启动那 ~4 秒省不掉：SSH 握手必须发生一次；远端探测本就有 30 秒缓存。
- 所有接口语义与返回结构不变，只是快了。

### 回归

- 测试 46 → 47：`cloud snapshot list is cached for 30s and invalidated by mutations`（第二次读命中缓存、删除云端快照后缓存作废并重新拉取）。

## [0.1.17] — 2026-12-07

补 0.1.16 的一处范围不一致：服务端与契约允许云端保留份数 1–365，而侧栏输入框仍限制在 1–100。

### Fixed

- 侧栏「云端保留份数」的校验、提示文案与输入框上限统一为 **1–365**（与 `lib/policy.js` 的 `RETENTION_MAX` 及契约 §5 一致）。
- 0.1.16 的行为不受影响：服务端本来就接受 1–365，只是界面把大于 100 的值挡在了本地；现在两端一致。

## [0.1.16] — 2026-12-07

**云端保留份数改为以服务器上的 `policy.json` 为准**，两台机器连同一台服务器时不再互相踩策略。

### Added

- 服务器新增 `policy.json`：`{ schema, version, cloudRetention, graceMinutes, updatedAt, updatedBy:{host,dshHome} }`。
- 新路由 `GET /policy` 与 `PUT /policy`（写入带版本校验）；`GET /status` 新增 `policy` 字段（含 `source`）。
- 设置「存储」里「云端保留份数」改为读云端值 + 修改入口，并显示来源（哪台机器、什么时候改的）。

### 三条语义（都是防误删）

1. **首次不自动创建**：读不到 `policy.json` 就沿用本机 `cloudRetention`（`source: local`），避免"哪台机器先跑备份，就用它本地的值当云端标准"。
2. **读不到就跳过清理**：服务器不可达时（`source: unreachable`）本次不做云端清理——宁可少清一次，也不拿猜测的值删别人的快照。
3. **写入带版本校验**：两台机器同时改时后者得到 409 `POLICY_CONFLICT`（响应带 `current`），不静默覆盖。

### Added（宽限期）

- `graceMinutes`（默认 30，范围 0–1440）：比它更新的快照不参与清理，其 blob 也不会被 GC。这样 A 刚上传、B 立刻按旧策略跑清理，也删不掉它。
- `pruneCloud` 返回值新增 `retention` 与 `protectedByGrace`。

### 边界

- 范围夹取：云端 `cloudRetention` 1–365（与本机配置一致），`graceMinutes` 0–1440。
- **本机设置不上云**：`localRetention`、缓存 TTL、内容范围仍留在各机配置里——它们描述本机资源，不是共享状态。
- 现有云端快照不受影响：策略值只要 ≥ 当前份数就一份不删，也不重传任何 blob。

### 回归

- 测试 41 → 46：夹取范围、"缺策略时不自动创建"、"不可达时报错而非给默认值"、"版本冲突不写一个字节"、"宽限期内的快照与其 blob 都受保护"。

## [0.1.15] — 2026-12-07

三个实机问题：重启没真的重启、恢复不彻底（孤儿会话）、安全快照无法关闭。

### Fixed

- **重启从未真正发生**。Windows 上 Node 的 `detached: true` 走的是 DETACHED_PROCESS，而 `powershell.exe` 5.1 在这个状态下**直接 exit 0、一行脚本都不执行**——所以日志里只有"已安排"，永远没有 "restart helper start"。
  - 改为 `cmd /c start /b powershell …`（不 detached，窗口依旧不可见）；
  - 启动后**校验助手真的写了日志**（脚本第一行写 `restart helper start`），校验不到就抛错——不再对界面谎报"已安排"；
  - 恢复成功后**自动重启**成为流程的一部分（`autoRestartAfterRestore`，默认开，3 秒后重启）；不重启界面不会刷新，这是实测结论。
- **恢复不彻底：孤儿文件原地保留**。恢复是覆盖式的、从不删除，所以恢复到更早的快照后，快照里没有的旧文件仍在磁盘上。用户侧表现是"工作区没了、会话还在、还被折叠成未分组"——因为分组由 `storages/workspace.json` 驱动，它被回滚成旧版后，多出来的会话目录就没有归属。
  - 新增 `restorePruneExtraneous`（默认开）：apply 写完文件后，把"磁盘上有、清单里没有"的文件**移入** `<dataDir>/restore-trash/<快照 id>/`（按相对路径保留层级，**不是删除**）；
  - 枚举使用与快照**完全相同**的 scope 规则，所以 `node_modules` / `attachments` / `runtimes` 等永远不会被碰；清单为空时直接跳过（防误清空）；
  - 恢复结果新增 `extraneousMoved` 与 `extraneousTrash`。

### Added

- `preRestoreSnapshot`（默认开）：可关闭恢复前的安全快照。它为真时每次 apply 都要全量扫描一遍（上万个文件、几十秒），还可能在 `localRetention` 边界触发本地清理；关掉后结果为 `preRestoreSnapshot: null`。
- `autoRestartAfterRestore`（默认开）：恢复成功后自动重启；结果带 `autoRestart`（成功）或 `autoRestartError`（失败，界面提示手动点按钮）。
- 设置里新增「恢复」分组，三个开关都能在界面上改；恢复结果卡会显示回收目录路径、以及"本次未生成安全快照"。

### 回归

- 测试 37 → 41：重启链路两条（`cmd start /b` 参数、助手没跑起来必须报错）、恢复三条（安全快照开关、回收目录、自动重启被接上）。
- 测试夹具显式关闭 `autoRestartAfterRestore`：否则测试里跑 apply 会**真的重启并杀掉跑测试的 DSH**（这也是本次排查中两次"一开就崩"的真凶）。

## [0.1.14] — 2026-12-06

**补丁**：恢复不该被"活跃会话"拦着。在线恢复本来就该能用，缺的是"恢复完立刻重启 DSH"这一环。

### Fixed

- **撤掉活跃会话拦截**。0.1.3 引入的 409 `ACTIVE_SESSIONS` 是把问题推给用户：实测运行中的 DSH **并不锁**这些文件（275/275 个会话文件用 `r+` 都能打开），拦下来没有依据。
- 真正要处理的是另一件事：DSH 只会对它**当前打开的会话**从旧偏移继续追加写，我们覆盖之后它会把那个文件尾部写乱。所以缺的不是拦截，而是**恢复后立即重启 DSH**。
- `POST /restore` 不再返回 409；apply 结果新增 `liveSessions`（执行时检测到多少个会话在写，仅作提示）；`acknowledgeActiveSessions` 保留但已不再起作用。

### Added

- **`POST /system/restart`：从 DSH 内部重启自己**。写一个 PowerShell 助手脚本，以 detached + `-WindowStyle Hidden` + `windowsHide` 启动：按 exe 路径结束相关进程 → 等待退出（上限 40 秒）→ 清掉 `ELECTRON_RUN_AS_NODE` → `Start-Process` 拉起 GUI（不弹控制台窗口）→ 全过程写入 `<dataDir>/logs/restart.log`。
- 可执行文件自动推断，顺序：`config.restartExePath` → `process.execPath` → `argv[0]` → `argv[2]` 推导 → 常见安装位置；推断不出时返回 409 `RESTART_TARGET_UNKNOWN` 并提示填配置。
- `GET /status` 新增 `restart: { exePath, source }`；新增配置项 `restartExePath`。

### 回归

- 测试 34 → 37。新增三条：目标推断的五个分支、重启脚本内容与单引号转义、detached + `windowsHide` 的启动参数。
- 原来断言"apply 被 409 拦住"的两条，改成断言"照常执行且如实报告 `liveSessions`"。

## [0.1.13] — 2026-12-06

**修复活跃会话闸门报错时"只有一行红字、没有『仍要继续』按钮"的问题。**

### 根因

0.1.3 引入的闸门是在 \`restoreSnapshot()\` 内部（任务体里）抛出的，而前端设计的"仍要继续（我知道）"按钮只在收到**同步 HTTP 409** 时才出现。于是实际表现是：apply 被正确拦住，但错误只能落到概览的任务行里，恢复区没有任何放行入口——用户被卡住。

### Fixed

- **闸门提前到建任务之前同步检查**：\`engine.startRestore()\` 在 \`mode === 'apply'\` 且未带 \`acknowledgeActiveSessions\` 时先数一次活跃会话，命中就抛 409（带 \`code: ACTIVE_SESSIONS\` 与 \`activeSessions\` 计数），前端据此显示「仍要继续」。
- \`restoreSnapshot()\` 内的同类检查保留为第二道保护。
- 明确 **dry-run 不参与该闸门**（它全程只读，本来就在闸门之前返回）。

### 回归

- 测试 33 → 34：\`the active-session gate answers synchronously, and never blocks a dry-run\`——同一份活跃会话夹具下，dry-run 能起任务、apply 未确认时\`同步抛 409\`且**不启动任务**、显式确认后能起任务。

## [0.1.12] — 2026-12-06

**修复一个会让恢复"看起来成功、其实几乎没写进去"的严重缺陷**：安全快照触发的垃圾回收，把恢复刚预下载到本地的 blob 全删了。

### 根因

0.1.2 把 `apply` 改成三段式（① 预下载并校验全部 blob → ② 落 `pre-restore` 快照 → ③ 纯本地回填）。但第 ② 步调用的 `createSnapshot()` 末尾会无条件执行 `store.prune(config.localRetention)` → `gc()`，而 `gc()` 的判据是"没有被任何**本地**清单引用"：

- ① 刚下载的云端 blob 此刻**没有任何本地清单引用**（引用它们的清单还在云端）；
- 于是 ② 把它们当成孤儿全部删除；
- ③ 读不到 blob，逐条 ENOENT。

实测后果：11322 个文件的云端快照只写回 1955 个（17%），而那 1955 个恰好是"本机本来就有同内容文件"的部分——所以 `~/.dsh` 看起来"没被覆盖"，其实是因为写进去的都是完全相同的字节。**任务还显示 `done`**，因为单文件失败只被计数，不会让任务抛错。

本地快照恢复不受影响（它的 blob 本来就被本地清单引用着）。

### Fixed

- **恢复流程的安全快照不再 GC**：`createSnapshot({ prune: false })`；并且把本次恢复要用的全部 sha 作为 `keepExtra` 传给 `store.gc()`/`prune()` 作为第二道保护——即使别处触发 prune，也删不掉正在恢复的数据。
- **失败清单落日志**：原来只打印"失败 N"，现在把前 20 条失败原因逐条写入 `recover.log`，超过的部分注明剩余数量。
- **文档漂移**（本周巡检发现）：
  - `docs/CONTRACT.md` §5 补齐 `POST /repair`（0.1.9 实现了路由但没写进契约）；
  - **Job** 对象补 `updatedAt` 与 `aborted`，并写明"只改 `state` 不置 `aborted` 会导致两个任务并行"；
  - `type` 枚举补 `repair`。
- 新增 `docs/COMPAT-REPORT.md`：本轮兼容巡检的逐项记录（DSH 0.2.2-rc.5 / cordis 4.1.0 / ssh2 1.17.0，均无更新）。

### 回归

- 测试 32 → 33：`the safety snapshot must not garbage-collect the blobs a restore just fetched`。**这条测试经过反向验证**：把两道保护都去掉，它变红（`failedCount` 期望 0、实际 1）；装回去，全绿。

### 两个使用建议（不是代码缺陷）

- `localRetention` 默认 3，而 `cloudRetention` 默认 15：本地快照很容易被安全快照挤掉。恢复前想保住"当前状态"，可先把 `localRetention` 调大。
- 恢复时若 DSH 正在运行，当前会话文件被占用会写失败（那 9 个失败文件多半是这个原因）。稳妥做法是先退出 DSH 再恢复。

## [0.1.11] — 2026-12-05

补上 0.1.5 欠的那半个功能：临时缓存的保留时长此前**只有配置项、没有输入框**，只能手改 `config.json`。

### Added

- **设置 → 存储** 新增「临时缓存保留 [__] 小时」输入框（`number`，1–720）：
  - 值绑定 `draft.blobCacheTtlHours`，初值优先级：当前配置 → `status.config.blobCacheTtlHours` → `status.cache.ttlHours` → 1；
  - 保存走既有 `PUT /config`；**非法值（空 / 非整数 / 越界）不发请求**，在该行下方就地报「小时数必须是 1–720 的整数」；
  - 计入「未保存的改动」计数；
  - 下方 hint 说明计时语义：从**最后一次使用**起算，所以「校验完放两天再恢复」不会重下。
- 原有的只读说明行保持不变，继续显示当前占用与生效值。

### 说明

0.1.5 引入 `blobCacheTtlHours` 时我只做了配置项 + 只读显示，用户仍然只能改文件——这不是「可设置」。本版把控件补齐。
## [0.1.10] — 2026-12-05

**修复"同一个任务被看门狗判死后仍在跑，用户再发起一个就变成两个任务并行"的连锁故障。** 症状是恢复报一堆 `ENOENT: … .download-<sha>.part`。

### 根因

0.1.2 加的任务看门狗只做了一件事：把 `job.state` 改成 `failed`、释放任务槽。**它并没有中断那个循环**——旧任务继续跑、继续用同一批临时文件名，于是：

- 用户再发起一次恢复 → 两个任务并行；
- 两者对同一个 blob 用同一个 `.download-<sha>.part` → 一方的 `finally` 删掉另一方正在写的临时文件 → `ENOENT`。

触发条件也很清楚：看门狗阈值 15 分钟 < 单次传输超时 30 分钟，慢链路上一次卡住的下载就会先被看门狗判死。

### Fixed

- **看门狗真的会中断任务**：任务带 `job.aborted` 标记，恢复/备份的所有循环每轮检查它并抛 `499`（"任务已中止"）。`cancelJob()` 与 `reapStaleJob()` 都会置位，所以"判死"之后那个循环会在一两个 blob 内退出。
- **每次下载用独立临时文件**：`.download-<sha>-<pid>-<序号>.part`。即使两个任务同时下载同一批 blob，也不会互相删掉对方的半成品。
- **看门狗阈值 15 → 45 分钟**：必须大于单次传输超时（30 分钟），否则一次正常的慢传输就会把任务误判为死亡。

### 回归

- 测试 30 → 32：`two concurrent restores do not delete each other downloads`（两个 restore 同时跑，断言两者都 0 失败、都校验通过）、`an aborted restore stops instead of running to completion`（第二轮检查时判中止，断言抛 499 且信息含"中止"）。
## [0.1.9] — 2026-12-05

0.1.8 的 salt 修复把恢复失败数从 6970 降到 39，剩下那批是**更早期快照上传、其清单已被清理、salt 无从查证**的陈旧 blob。本版给这类"孤儿密文"一条救援通道。

### Added

- **`POST /repair` 与 CLI `repair`**：对指定快照，找出**用已知 salt 都解不开**的云端 blob，用**本机文件内容**（清单里记的路径，且要求内容哈希仍等于该 blob 的哈希）按当前密钥重新加密并覆盖。
  - 默认 `dry-run`，只报告不动云端；`mode: "apply"` / `--apply` 才真正覆盖。
  - `olderThanMs` / `--older-than`：只检查某个时刻之前上传的 blob。用一次 readdir 拿到全量 mtime，避免逐个 `stat`（8000 次 stat 要几分钟）。
  - 覆盖之后新老清单都能读到：新清单用自己的 salt，老清单靠多 salt 回退。
  - 无法修复的会如实列出（本机文件已改、或内容哈希不再匹配）。

### Fixed

- **上传覆盖会失败**：SFTP v3 的 `rename` 不允许覆盖已存在目标（返回 Failure）。`upload()` 现在遇到这种情况会先删目标再重试一次 rename——正常上传不受影响，但"覆盖修复"必须依赖它。

### 实战结果

对真实云端跑了一次修复：筛出 40 个陈旧 blob，全部用本机文件重新加密覆盖，随后逐个下载解密 + SHA-256 校验 **40/40 通过**。

### 回归

- 测试 29 → 30：`a stale blob whose salt is lost can be re-sealed from the local file`（dry-run 不得改动云端；apply 后上传的密文必须能用当前密钥解开且哈希一致）。
## [0.1.8] — 2026-12-05

**修复一个会让云端备份无法恢复的加密设计缺陷。** 若你恢复时见过 `解密失败：口令错误或文件损坏`（部分 blob 成功、部分失败），升级到本版后**直接重新执行恢复即可，不需要重新上传**。

### 根因

每份快照各自 `newSalt()` 生成 KDF salt，而 blob 是**按内容哈希共享**的：后一份快照上传时，"已存在"的 blob 会被跳过（保持它们原来的加密），但新清单只记录自己的 salt。于是用新清单恢复时，用新 salt 派生密钥去解旧 salt 封的 blob → 解不开。

实测现场：某次恢复 8351 个 blob，6970 个失败、1381 个成功——而 1381 恰好等于"本次新上传"的数量，6970 恰好等于"因已存在被跳过"的数量。

### Fixed

- **固定 KDF salt**：`encryption.kdfSalt` 在首次加密上传时生成并写入配置，此后所有快照共用同一个 salt（每份清单也记同一个值），使"内容共享 + 加密"重新自洽。
- **多 salt 回退解密**：恢复时以清单自带 salt 优先，失败则依次尝试所有已知 salt（配置里的 `knownSalts` + 本地与云端清单中的 salt）。用了历史 salt 的 blob 计入结果的 `legacyBlobs`，并在日志注明。
- **salt 记忆持久化**：`encryption.knownSalts` 记录所有见过的 salt 并写入配置。老清单迟早会被保留策略清掉，届时要靠这份记忆才能解开仍在被引用的老 blob。

### 回归

- 测试 27 → 29：`the KDF salt is generated once and then reused across snapshots`、`a blob sealed under an older salt is recovered by the fallback key ring`（造一个用旧 salt 封的 blob + 声称新 salt 的清单：不带回退必然失败，带上回退解开且 `legacyBlobs=1`）。
## [0.1.7] — 2026-12-05

临时缓存回收改用**小时**为单位，并把 TTL 的计时起点从"下载完成"改成"最后一次使用"。

### Changed

- **配置键改名并改成小时**：`blobCacheTtlMinutes` → **`blobCacheTtlHours`**，默认 **1**，范围 **1–720**（30 天）。
  旧配置无需手动修改：`blobCacheTtlMinutes` 会按 `ceil(minutes / 60)`、最小 1 自动迁移到小时，旧键随后删除。
- **TTL 从"最后一次使用"起算**：读命中（校验或恢复时从本地库取到该 blob）会把它的 mtime 刷新到当前，节流 60 秒避免一次校验上万文件写两万次 mtime。因此"校验完放两小时再恢复"不会被判过期。
- `GET /status` 的 `cache.ttlMinutes` → **`cache.ttlHours`**；侧栏文案改为「最后一次使用后闲置 N 小时后自动清理」，并在旧宿主只给 `ttlMinutes` 时按 `ttlMinutes / 60` 四舍五入兜底。

### Added

- **第三条保护：下载进行中整轮跳过**。本地库存在 `.download-*.part` 时不做任何清理，避免在传输旁边做删除动作。

### 关于"大文件下载超过 TTL 会不会损坏"（FAQ 已收录）

不会，有四层保护：传输中的数据在 `.download-<sha>.part` 且所有列举都跳过 `.part`；blob 文件只在下载完成 + 解密 + SHA-256 校验通过后才出现；mtime 是写入时刻，传多久都不显旧；任务运行与下载进行中都会整轮跳过。真正的硬限制是**单次传输超时 30 分钟**（单个 blob 超时会被中断重试）。

### 回归

- 测试 25 → 27：`TTL is configured in hours and old minute configs migrate upward`（默认值、上下限、旧键迁移）、`reading a blob refreshes its idle clock, and in-flight downloads block the sweep`（touch 后不清、`.part` 存在时判定为在途、过期后才清）。
## [0.1.6] — 2026-12-05

**0.1.4 与 0.1.5 在 DSH 里加载失败，本版修复。** 如果你装过这两版，插件会显示为不可用（控制 API 不监听、侧栏读不到数据），请升级到 0.1.6 并重启 DSH。

### Fixed

- **插件入口一调用就抛 `ReferenceError: version is not defined`**（0.1.4 引入）：0.1.4 把硬编码的 `export const version = '0.1.0'` 改成了 `export { PLUGIN_VERSION as version } from './engine.js'`，但 `apply()` 里仍有一句 `engine.version = version` —— 再导出**不会**在当前模块作用域建立绑定。
  - 表现：DSH 里该插件 `fiberPhase=failed`、诊断信息 `version is not defined`；控制 API 不监听；侧栏显示"后端不可达"，版本号退化成客户端里硬编码的 `0.1.0` 兜底值（看起来像"版本没改"）。
  - 修法：`import { Engine, PLUGIN_VERSION } from './engine.js'` + `export const version = PLUGIN_VERSION`，并删掉重复的 `engine.version = version`（Engine 构造里已从 `package.json` 取值）。
- **客户端版本号兜底值写死 0.1.0**：`status.plugin.version` 缺失时会显示 `v0.1.0`，容易误导。现在显示 `—`。

### Added

- **`test/entry.test.mjs`：真的调用一次 `apply()` 并请求 `/status`**。这类"能 import、能过 `node --check`、能过单测，但 DSH 真调用时才炸"的错误，以前没有任何一层能拦住；现在 CI 每次都会执行它（校验导出的 `version` 与 `package.json` 一致、`/status` 能应答、`cache`/`guard` 字段存在）。测试总数 24 → 25。
## [0.1.5] — 2026-12-05

「校验下载的那几百 MB 到底什么时候释放」——现在有明确答案：闲置一段时间后自动回收，而且关机错过的会在启动时补扫。

### Added

- **临时 blob 自动回收**（配置 `blobCacheTtlMinutes`，默认 60，范围 5–10080）。
  - **什么叫临时**：为校验或恢复下载下来、但**没有任何本地快照引用**的 blob。判断方式是"内容哈希不在任何 `local/snapshots/*.json` 的文件表里" + "文件 mtime 超过 TTL"（mtime 就是下载时间，不需要额外记账）。
  - **触发**：① 插件启动时立即补扫一次（覆盖 DSH 没开、期间已过期的场景）② 之后心跳每 5 分钟试一次。
  - **两条安全边界**：有任务在运行（可能正在读这些 blob）时整轮跳过；未超 TTL 的一律不动（刚下载的不会误删）。
  - **绝不越界**：只删 `local/store/` 下未被本地清单引用的过期 blob，绝不触碰 `local/snapshots/`、`pre-restore` 快照与云端归档。
- **`GET /status` 新增 `cache`**：`{ temporaryBlobs, temporaryBytes, ttlMinutes, lastSweepAt }`；侧栏「存储」分组新增一行「临时缓存 N 个 · X MB」，为 0 时显示「无」。

### 说明（为什么恢复不用重新下载）

- 完整校验下载并通过哈希校验的 blob **直接进本地内容寻址库**，与本地快照的 blob 同一套存储；随后的恢复命中本地即不联网。
- 未校验直接 `apply` 时，恢复第一阶段本来就会预下载并校验全部 blob（0.1.2 的三段式），所以不存在"没校验就恢复"。

### 回归

- 测试 22 → 24：`temporary blobs are swept only when unreferenced AND past the TTL`（造三个 blob：被引用 / 过期孤儿 / 刚下载的孤儿，断言只删过期孤儿）、`temporary-blob sweep skips while a job runs, and reports cache usage`（任务在跑时一个都不删，结束后才清）。
## [0.1.4] — 2026-12-05

三个体感问题：云端列表慢、选好的恢复目标会丢、版本号报错。

### Fixed

- **云端快照列表 9.5 秒 → 0.6 秒**：列表原来要读完整清单，而今每份清单含 1.1 万个文件的表（约 1.5 MB），每次打开页面都要把这些字节全部拉下来。现在上传时额外写一份 `snapshots/<id>.meta` 旁路文件（只含列表要展示的字段），列表优先读它；老快照没有旁路文件时回落到完整清单，并**顺手补写**一份。实测真机：首次 9.5 秒（含补齐两个老快照），之后 **0.59 秒**。
- **旁路文件后缀与旧版本兼容**：旁路文件用 `.meta` 而不是 `.meta.json`——旧版本的列举逻辑按 `.json` 结尾过滤，用 `.json` 结尾会被当成第二份清单，同一条快照显示两行。新增的 `classifySnapshotFile()` 同时把早期构建写下的 `.meta.json` 识别为旁路、把 `.part` 直接忽略，因此**升级后重复行自动消失，不需要清理服务器上的任何文件**。
- **恢复目标不再丢**：`target` 原先只存在组件 state 里，切走页面就没了。现在选择会存进浏览器本地存储（键 `dsh-cloud-recover:restore-target`），回来时自动恢复；恢复前会校验该 id 仍存在于当前本地/云端列表且记录不超过 7 天，否则静默清键（不会复活已被删除的快照）。`acked` 与 `RESTORE` 输入词**绝不持久化**——重新进入页面必须重新勾选并重新输入。
- **版本号恒报 0.1.0**：`lib/index.js` 里有一个早期硬编码的 `version` 常量，覆盖了从 `package.json` 推导出的值。现在版本号只有一个来源（`package.json`）。

### Changed

- 保留策略（云端清理）改为读取完整清单（GC 需要文件表），列表路径不再触碰大文件。
## [0.1.3] — 2026-12-05

把 0.1.2 之后列出的四项待办做完：恢复前两道闸门、上传后大小校验、任务可中止。配置与快照格式不变。

### Added

- **闸门一 · 活跃会话**：`apply` 写盘前检查最近 `restoreActiveWindowMinutes`（默认 10）分钟内被写过的会话文件；命中则返回 **409 `ACTIVE_SESSIONS`**，必须带 `acknowledgeActiveSessions: true` 才继续。侧栏在恢复区给出「仍要继续（我知道）」按钮，CLI 用 `--acknowledge-active`。
  意义：DSH 还在把会话写回磁盘时恢复，恢复出来的内容会被立刻覆盖——这种失败很隐蔽，所以默认拦截。
- **闸门二 · 磁盘空间预检**：按清单算出**尚未在本地**的 blob 总字节（同一哈希只算一次），与数据目录所在卷的可用空间比较并留 64 MB 余量；不够返回 **507 `ENOSPC_PREFLIGHT`**，报错写明「还需要下载 X MB，只剩 Y MB」。
- **上传后比对远端大小**：原子 `rename` 之后再 `stat` 远端，与本地字节数不一致就删除远端文件并报错——防「rename 成功但字节没到齐」。
- **任务可中止**：`POST /job/cancel` 把运行中的任务标为 `cancelled` 并断开连接，让在途 I/O 立刻失败；没有运行中任务时返回 400。侧栏概览的进度行右侧新增「中止任务」（带确认），`cancelled` 状态显示为「已中止」且进度归零。

### Changed

- 活跃会话窗口成为配置项 `restoreActiveWindowMinutes`（默认 10，范围 1–1440），不再只能改代码。
- `Job.state` 枚举新增 `cancelled`；`POST /restore` 请求体新增可选 `acknowledgeActiveSessions`。

### 回归

- 测试从 17 增至 20：活跃会话拦截、磁盘空间预检、任务中止后任务槽释放。
- `docs/CONTRACT.md`、`docs/RESTORE.md`、`docs/FAQ.md`、README（中英）同步三段式流程、两道闸门、错误码与 CLI 参数。
## [0.1.2] — 2026-12-04

一组针对"网络在错误时刻断掉"的加固。全部改动都在 Host 半边，配置与快照格式不变，已存快照可直接恢复。

### Fixed

- **远端调用没有超时**：原先只有 `connect()` 有 25 秒握手超时，每一次 SFTP 读/写都没有截止时间。拔网线或机器休眠后 TCP 变 half-open，`await` 永不返回——表现就是进度卡在「校验 7%」，任务状态永远 `running` 且永久占用任务槽。现在普通操作 120 秒、大文件传输 30 分钟硬超时；超时会主动断开那条半死连接、给出可读原因，并纳入"重连一次再重试"的瞬时错误分类。
- **恢复是边下边写**：`apply` 原先在循环里逐个 `fetchBlob()`（缺就现下）然后立刻写入 `~/.dsh`，断网会留下**半个恢复好的 DSH**。现在改为三段式：① 预下载全部 blob 并逐个校验（**完全不写 `~/.dsh`**）→ ② 通过后才落 `pre-restore` 快照 → ③ 纯本地回填，不再联网。下载阶段失败会明确报「未改动 ~/.dsh」并列出受影响的 blob。
- **上传与写清单不是原子操作**：中断会在最终文件名上留下被截断的文件，而"是否已存在"只看文件名，于是截断 blob 会被永久当成已完成（直到恢复时才被哈希校验发现）。现在先写 `<sha>.dcr.part` / `<id>.json.part`，成功后 `rename` 到最终名；`.part` 不参与存在性判断。

### Added

- **任务看门狗**：任务 15 分钟没有任何进展即判为失败、断开远端连接、释放任务槽（此前一个卡死的任务会让后续所有请求返回 409）。
- 回归测试从 14 增至 17：断网时 `~/.dsh` 必须一个字节都不变且不留 `pre-restore` 快照；本地 blob 齐全时恢复完全不依赖网络；无进展的任务会被回收。
## [0.1.1] — 2026-12-04

修掉首轮真实使用暴露的三个问题，并补上对应回归测试。

### Fixed

- **调度器重复触发**：上一轮备份还在跑（大上传可能十几分钟）时，每 60 秒的心跳会再触发一次，日志里堆出 `自动备份失败：已有任务在运行` 的假错误。现在任务在跑时整拍跳过。
- **“上次自动备份”的快照 id 为空**：成功记录取自任务结果的 `manifest.id`，而结果里其实叫 `snapshot.id`，导致 `lastResult.snapshot` 恒为 null；已改为优先取 `snapshot.id`。
- **侧栏首屏多付两次 SSH 握手**：`GET /status` 与 `GET /snapshots` 各自新建一条连接（一次握手约 3 秒，实测 `/snapshots` 曾超过 10 秒未返回）。现在引擎内复用同一条连接（空闲两分钟自动断开），`GET /status` 的远端状态改为 30 秒缓存，并新增 `remote.checkedAt` / `remote.cached` 两个字段；列表、删除、云端导出共用这条连接。

### Added

- 回归测试：任务进行中第二次心跳不得再起一次；成功记录必须带上快照 id（测试总数 13 → 14）。
## [0.1.0] — 2026-12-04

首个版本。发布节奏与页面上的 `package.json` `version` 一致（`0.1.0`）。

### Added

- **数据目录可迁移**：`config.json`（含口令字段）固定在配置根 `%USERPROFILE%/dsh-cloud-recover`，「数据目录」（`local/` 快照库、`keys/`、`logs/`、`state.json`）可以用 `POST /datadir` 整体复制到另一块盘：返回 `{ ok, from, to, copied, bytes, oldKept, restartRequired }`，旧目录保留不删、重启生效；拒绝放进 `~/.dsh`，拒绝覆盖目标已有的同名条目。放到另一块盘的理由：整盘或整用户目录级删除时，同盘的备份会一起没。
- **异常守护开关 `emergencyGuard`（默认关闭）**：会话数从 ≥5 掉到 0、插件数从 ≥3 掉到 0、或 `profiles/<profile>/package.json` 消失时，在侧栏告警（30 分钟内只报一次），数据经 `GET /status` 的 `guard` 字段下发。**只告警**：不写 `~/.dsh`、不自动恢复、不自动删除任何文件或快照。

- **自动备份**：每日定时（`backupTime`，默认 `22:00`，本机时间）扫描内容集并生成快照；`catchUp` 在 DSH 启动时若发现今天该跑还没跑，补跑一次（`lib/scheduler.js`）。
- **手动备份**：侧栏页面「立即备份」生成 `kind: manual` 快照（`POST /backup`）；任务槽只有一个，运行中重复请求返回 409。
- **内容寻址的增量存储**：blob 以内容 sha256 命名并按前两位分桶（`store/<ab>/<sha256>`），同样的内容只存一份；上传前用 SFTP `stat` 探测远端已有 blob 并跳过，因此后续快照基本只传增量（`lib/store.js`、`lib/archive.js`、`lib/transport.js`）。
- **侧栏一级页面**：`sidebar.panellist` 按钮 + `main` 页面（key `cloud-recover`），单页分「概览 / 手动备份 / 本地与云端快照 / 恢复区 / 设置（计划·存储·云端连接·加密与密钥）/ 日志尾巴」，底部三键（测试连接 / 保存设置 / 重新读取）为贴底悬浮条（`lib/client.js`）。
- **本地与云端快照列表**：两张表共用同一套 `SnapshotMeta`（时间、类型、会话数、工作区、插件数、任务数、大小、加密、操作）；云端不可达时展示 `cloudError` 而不是空表（`GET /snapshots`）。
- **设置页**：自动备份时间与开关、补跑、本地/云端保留条数、上传开关、内容集逐项开关（含附件/皮肤/依赖/运行时/凭据）、远端 host/port/user/认证方式/密钥路径或密码/远端目录、加密开关与口令、公钥展示与轮换、「测试连接」、保存（`PUT /config`）。
- **一键恢复**：`dry-run` 分两级——列表「快检」只核对 blob 是否齐全（按 2 位桶批量 readdir），恢复区「完整校验（下载+解密）」才逐 blob 比对哈希；`apply` 需 `confirm: "RESTORE"`，页面上还需勾选确认框并输入 `RESTORE` 才能点（`lib/restore.js`、`POST /restore`）。**本次交付未执行任何恢复**，详见 `docs/RESTORE.md`。
- **CLI**：`scripts/dcr.mjs`（`bin: dsh-cloud-recover`）提供 `list` / `materialize` / `restore`，DSH 未启动时也能列出快照、把快照重组为明文 `tar.gz`、或直接恢复。
- **加密上传**：云端 blob 为 AES-256-GCM 分块密文，密钥由口令经 `scrypt` 派生，每个快照独立 salt，参数记录在清单的 `encryption` 字段（`lib/crypto.js`、`POST /remote/test` 之外的上传链路）。
- **保留策略**：`localRetention`（默认 14）与 `cloudRetention`（默认 30）超额后清理，且只清理本插件命名空间内的 `snapshots/*.json` 与不再被任何保留清单引用的 `store/*`。
- **回环控制 API**：`127.0.0.1:39070` 上的完整路由表（`/status`、`/config`、`/snapshots`、`/backup`、`/snapshots/delete`、`/restore`、`/job`、`/materialize`、`/keypair`、`/keypair/rotate`、`/remote/test`、`/datadir`、`/logs`），统一 `{ ok }` / `{ ok: false, error }` 形状。
- **配置脱敏**：`remote.password` 与 `encryption.passphrase` 在读接口一律返回空串，另给 `remote.passwordSet` / `encryption.passphraseSet` 布尔位。

### Changed

- **数据目录默认放在 `~/.dsh` 之外**（`%USERPROFILE%\dsh-cloud-recover`）：快照与它要救的数据分开存放，避免一次误删或误恢复同归于尽。
- **内容集默认精简**：附件（约 189 MB）、皮肤（约 314 MB）、`node_modules`（约 152 MB）、`dsh-runtimes`（约 89 MB）默认关闭，把单次快照压到几百 MB 以内；需要时逐项打开。
- **profile 行的 `config` 只作初值**：之后以 `<dataDir>/config.json` 为准，避免升级包时被 patch 覆盖用户设置。
- **控制 API 固定回环端口 `39070`**，只监听 `127.0.0.1`；`token` 非空时额外要求 `x-recover-token`。

### Security

- 云端内容加密：AES-256-GCM + `scrypt`（`N: 32768, r: 8, p: 1`，每快照独立 salt）；本地副本保持明文以便 `dry-run` / `materialize`。
- 清单明文**只含路径与哈希**（外加大小、mtime、`scopes`、`encryption` 参数）：换取"不解密即可列出云端条目"，代价是文件名与用量对服务器可见——取舍已写进 `SECURITY.md`。
- 口令默认存本机 `config.json`（`0600`），换取无人值守的每日备份；也可用 `encryption.passphraseEnv` 从环境变量读取（非空时优先）。
- SFTP 首选 ed25519 密钥（插件自生成 `<dataDir>/keys/id_ed25519`，私钥 `0600`），密码方式仅作兼容；公钥轮换后旧公钥立即失效。
- 硬约束：`apply` 前必落一份 `kind: 'pre-restore'` 的本地快照（内容寻址去重，几乎不占额外空间）；清单 `files[].p` 限制在 `dshHome` 内，拒绝 `..` 与绝对路径；`apply` 只覆盖清单里出现的路径，不删除多余文件。
- 控制 API 不对外暴露；文档明确要求不要把云厂商 API 密钥粘进任何插件配置。

[0.3.6]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.2.6...v0.3.0
[0.2.6]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.19...v0.2.0
[0.1.19]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.18...v0.1.19
[0.1.18]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.17...v0.1.18
[0.1.17]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/MCviseron/dsh-cloud-recover/releases/tag/v0.1.0
