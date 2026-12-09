# dsh-cloud-recover — 冻结契约 (v0.1.0)

本文件是**两端共同遵守的接口契约**。主机半边（`lib/index.js` 及 `lib/*.js`）与浏览器半边
（`lib/client.js`）都只依赖这里写下的形状；任何一侧想改字段，先改这里。

插件 id：`cloud-recover`　包名：`dsh-cloud-recover`　侧栏 id/key：`cloud-recover`

---

## 1. 目录结构

```
dsh-cloud-recover/
  package.json           # dsh.bundle.patch + dsh.client.inject
  cordis.patch.yml       # profile roster 行（id: cloud-recover）
  lib/index.js           # Host 入口：name / DEFAULT_CONFIG / apply(ctx)
  lib/config.js          # 配置加载、默认值、脱敏、时间解析
  lib/crypto.js          # scrypt 派生 + AES-256-GCM 分块封装
  lib/stats.js           # 扫描 DSH 状态：会话数/工作区数/插件数/任务数 + 内容集
  lib/store.js           # 本地快照仓库（blob 去重 + manifest）
  lib/transport.js       # ssh2 SFTP：连接/上传/列举/下载/删除/探测
  lib/archive.js         # 快照构建、上传、保留策略、清理
  lib/restore.js         # 恢复：dry-run / apply（加固：先落一份 kind: pre-restore 的本地快照）
  lib/server.js          # 回环 HTTP API（本节 §5）
  lib/scheduler.js       # 每日定时 + 错过补跑
  lib/client.js          # 浏览器半边：侧栏按钮 + 一级页面
  scripts/dcr.mjs        # CLI：DSH 没起来也能 list/materialize/restore
  docs/                  # 契约、云端配置、客户端配置、恢复手册
```

---

## 2. 配置（`<configDir>/config.json`，可被 profile 行 config 覆盖初值）

`configDir` 固定为 `%USERPROFILE%/dsh-cloud-recover`，只放 `config.json`；可迁移的「数据目录」`dataDir` 见 §3——配置与口令不随数据目录搬家。

默认值（`lib/config.js` 为唯一权威）：

```js
{
  version: 1,
  enabled: true,                 // 整插件开关
  port: 39070,                   // 回环控制 API 端口
  token: '',                     // 可选：非空时要求 x-recover-token
  scheduleEnabled: true,
  backupTime: '22:00',           // 本机时间 HH:MM
  catchUp: true,                 // 启动时若今天该跑还没跑，补一次
  localRetention: 14,            // 本地快照保留条数
  cloudRetention: 30,            // 云端保留份数的**首次/离线回退值**；服务器上有 policy.json 时以它为准（见 §5 /policy）
  uploadEnabled: true,           // 生成快照后是否上传云端
  uploadRetries: 3,            // 上传遇瞬时网络错误的重试次数（0–10）
  uploadRetryDelayMs: 5000,    // 首次退避毫秒（1000–120000），指数退避
  blobCacheTtlHours: 1,          // 临时 blob 缓存 TTL（小时，范围 1–720）：无本地快照引用的下载内容闲置多久后清理；旧键 blobCacheTtlMinutes 自动按 ceil(分钟/60)、最小 1 迁移
  emergencyGuard: false,         // 异常守护：只告警，不写 ~/.dsh / 不自动恢复 / 不自动删除
  restoreActiveWindowMinutes: 10,  // apply 时统计"近期写入会话数"的窗口（分钟）：只回填 liveSessions 作提示，不再拦截
  preRestoreSnapshot: true,      // apply 前是否落 kind:'pre-restore' 快照；关掉则结果里 preRestoreSnapshot 为 null
  autoRestartAfterRestore: true, // apply 成功后自动安排 3 秒后重启 DSH（与 POST /system/restart 同一套机制）
  restorePruneExtraneous: true,  // apply 后把"磁盘上有、清单里没有"的文件移入 <dataDir>/restore-trash/<快照 id>/（不是删除）
  restartExePath: '',            // 重启 DSH 用的可执行文件路径；空则自动推断（见 §5 POST /system/restart）
  scopes: {                      // 内容集（默认=精简核心）
    sessions: true,              // ~/.dsh/sessions（会话全文 .zstd）
    storages: true,              // ~/.dsh/storages（workspace.json / schedule.json / 缓存）
    profilesConfig: true,        // profiles/<p>/{package.json,cordis.patch.yml,pnpm-lock.yaml}
    rootFiles: true,             // ~/.dsh 根级小文件（*.json / .anonymous-user-id / .dshw-*）
    credentials: true,           // .credentials.yaml（可关）
    pluginData: true,            // *-plugin / task-board / .agent-presets / dsh-usage / llm-deepseek
    attachments: false,          // ~/.dsh/attachments（189MB）
    skins: false,                // skin-center + skins（314MB）
    nodeModules: false,          // profiles/<p>/node_modules（152MB，可 pnpm 重装）
    runtimes: false              // dsh-runtimes（89MB，可重下）
  },
  remote: {
    host: '', port: 22, user: 'root',
    authMode: 'key',             // 'key' | 'password'
    keyPath: '',                 // 空 = 用插件自生成密钥 <dataDir>/keys/id_ed25519
    password: '',                // 仅 authMode==='password'
    root: 'dsh-backups'          // 远端相对 HOME 的目录
  },
  encryption: {
    enabled: true,               // 云端内容加密（本地始终明文）
    passphrase: '',              // 存于本机 config.json（0600），文档需明示
    passphraseEnv: '',           // 非空则优先读环境变量
    kdfSalt: '',                 // 首次加密上传时生成并写入；此后所有快照共用（跨快照必须稳定，见 §7）
    knownSalts: []               // 见过的全部 salt（持久化记忆）：多 salt 回退解密用，见 §7
  },
  dshHome: '',                   // 空 = process.env.DSH_HOME ?? ~/.dsh
  dataDir: '',                   // 空 = %USERPROFILE%/dsh-cloud-recover（刻意不在 ~/.dsh 内）；可迁到别的盘，见 §3
  profile: ''                    // 空 = 'desktop'
}
```

**脱敏规则（`GET /status`、`GET /config`）**：`remote.password`、`encryption.passphrase`
一律返回 `''`，并附布尔位 `remote.passwordSet` / `encryption.passphraseSet`；
`PUT /config` 收到空串表示“保持不变”，收到 `null` 或 `'-'` 表示清空。

**异常守护（`emergencyGuard`，默认 `false`）**：开启后只做告警。

触发条件（任一命中）：

- 会话数从 ≥5 掉到 0；
- 插件数从 ≥3 掉到 0；
- `profiles/<profile>/package.json` 消失。

节流：30 分钟内只报一次。告警通过 `GET /status` 的 `guard` 字段交给侧栏展示。

**行为边界（硬）：只告警——不写 `~/.dsh`、不自动恢复、不自动删除任何文件或快照。** 它不改变任何数据，只是把"看起来被重置了"这件事告诉你。

---

## 3. 存储布局

本机分两块：**配置根固定、数据目录可迁移**。

配置根（固定）：`%USERPROFILE%/dsh-cloud-recover/` 只放 `config.json`（配置与口令，0600）。迁移数据目录时它不动。

数据目录 `<dataDir>`（默认 `%USERPROFILE%/dsh-cloud-recover`，**不在 ~/.dsh 内**，避免同归于尽；可用 `POST /datadir` 整体迁到另一块盘）：

```
keys/id_ed25519  keys/id_ed25519.pub     # ed25519，首次启动生成，0600
local/store/<ab>/<sha256>                # 明文 blob，按内容寻址去重
local/snapshots/<id>.json                # 清单（§4）；kind: 'pre-restore' 的安全快照也在这里（去重后几乎不占空间）
logs/recover.log                         # 滚动日志（最近 2000 行）
state.json                               # 运行状态与守护节流
```

**迁移（`POST /datadir`）**：把数据目录整体复制到新路径，返回 `{ ok, from, to, copied, bytes, oldKept, restartRequired }`。

- 旧目录**不删**（`oldKept: true`），确认新目录可用后由用户手工清理；
- 新路径**重启 Host 后生效**（`restartRequired: true`）；
- 拒绝把数据目录放进 `~/.dsh` 之内；目标位置已有同名条目时拒绝，不覆盖。

**为什么建议放到另一块盘**：整盘故障、或整用户目录级删除（重装系统、清空 HOME、误删整棵目录）时，同盘的"备份"会跟着一起没；把数据目录挪到另一块物理盘或另一台机器，灾备才真正成立。

云端 `<remote.root>`（相对远端 `$HOME`）：

```
store/<ab>/<sha256>.dcr                  # AES-256-GCM 加密 blob
snapshots/<id>.json                      # 清单（明文元数据，内容加密）
```

快照 id：`snap-YYYYMMDD-HHMMSS`（本机时间）。

---

## 4. 清单 schema（`version: 1`）

```json
{
  "version": 1,
  "id": "snap-20261203-220000",
  "kind": "auto",
  "createdAt": "2026-12-03T22:00:03.120+08:00",
  "createdAtMs": 1796300403120,
  "host": "w",
  "dshHome": "C:\\Users\\25639\\.dsh",
  "profile": "desktop",
  "scopes": ["sessions", "storages", "profilesConfig", "rootFiles"],
  "stats": { "files": 261, "bytes": 556000000, "sessions": 248, "workspaces": 38,
             "plugins": 16, "bundles": 6, "tasks": 9 },
  "encryption": { "enabled": true, "kdf": "scrypt", "salt": "<base64>", "N": 32768, "r": 8, "p": 1 },
  "files": [ { "p": "sessions/<ws>/<sid>/session.v4.jsonl.zstd", "h": "<sha256 hex>", "s": 12345, "m": 1796300000 } ],
  "totals": { "newBlobs": 12, "reusedBlobs": 249, "uploadedBytes": 8123456 }
}
```

- `p` 相对 `dshHome`，正斜杠；`h` 为内容 sha256；`s` 字节数；`m` mtime（epoch 秒）。
- 快照构建时对每个文件**只读一次**：写入 blob 的字节就是被哈希的字节，`h` 与 blob 内容必然一致
  （运行中的会话在追加写入，分两次读会出现“哈希对应 A、内容却是 B”的坏条目）。
- 读文件期间发现大小变化，会再读一次取稳定视图，并计入 `totals.volatile`；
  读不了的文件（被独占锁、刚好被删）记进 `skipped` 并继续，不让单个文件毁掉整份快照。
- `encryption.enabled` 表示**该快照的 blob 在云端是否加密**；本地副本永远不明文加密。
- 清单本身明文（含路径），便于不解密就列出云端条目；内容（会话正文、凭据）是密文。文档需写明这一取舍。

**SnapshotMeta（UI 列表项，两处列表共用）**：

```json
{ "id": "snap-...", "kind": "auto|manual", "createdAt": "ISO", "createdAtMs": 1796300403120,
  "files": 261, "bytes": 556000000, "sessions": 248, "workspaces": 38, "plugins": 16,
  "bundles": 6, "tasks": 9, "scopes": ["sessions", "..."],
  "encrypted": true, "uploaded": true, "uploadedAt": "ISO|null", "source": "local|cloud",
  "volatile": 0, "skipped": 0 }
```

---

## 5. HTTP API（`127.0.0.1:<port>`，CORS `*`）

统一错误形状：HTTP 4xx/5xx + `{ "ok": false, "error": "人类可读原因" }`。
成功一律 `{ "ok": true, ... }`。可选请求头 `x-recover-token`（仅当 config.token 非空）。

| 方法 | 路径 | 请求体 | 响应要点 |
|---|---|---|---|
| GET | `/status` | — | `{ ok, plugin:{name,version}, runtime:{ scheduleEnabled, backupTime, nextRunAt, lastRunAt, lastResult, catchUp, job }, paths:{dshHome,dataDir,profile,remoteRoot,logPath}, key:{exists,publicKey,fingerprint,path}, local:{snapshots,bytes,last}, remote:{configured,reachable,error,remoteRoot,freeBytes}, guard, cache:{ temporaryBlobs, temporaryBytes, ttlHours, lastSweepAt }, restart:{ exePath, source }, policy:{ ok, found, source, cloudRetention, graceMinutes, version, updatedAt, updatedBy, error, localFallback }, config, serverTime }` |
| GET | `/config` | — | `{ ok, config }`（脱敏） |
| PUT | `/config` | 部分 config | `{ ok, config }`（脱敏） |
| GET | `/snapshots` | — | `{ ok, local:[SnapshotMeta], cloud:[SnapshotMeta], cloudError?:string }` |
| POST | `/backup` | `{ kind?:'manual', upload?:boolean }` | `{ ok, jobId }`；已有任务时 409 |
| POST | `/upload` | `{ id }` | `{ ok, jobId }`；补传已存在的本地快照（不新建）；本地无该快照 404 |
| POST | `/snapshots/delete` | `{ id, where:'local'\|'cloud'\|'both' }` | `{ ok, deleted:{local,cloud} }` |
| POST | `/restore` | `{ id, where:'local'\|'cloud', mode:'dry-run'\|'apply', confirm?:'RESTORE', passphrase?:string, acknowledgeActiveSessions?:boolean }` | `{ ok, jobId }`；`apply` 可能 507 `ENOSPC_PREFLIGHT`（见下）；结果含 `liveSessions`（近期有写入的会话数，仅提示）、`preRestoreSnapshot`（可为 `null`，取决于配置）、`extraneousMoved` / `extraneousTrash`（孤儿文件移入回收目录的数量与目录）、`autoRestart` / `autoRestartError`（恢复后自动重启的结果）；`acknowledgeActiveSessions` 已无作用，保留兼容 |
| GET | `/job` | — | `{ ok, job:Job \| null }` |
| POST | `/job/cancel` | — | `{ ok, job }`（`state` 变 `cancelled` 并释放任务槽）；没有运行中任务时 400 |
| POST | `/repair` | `{ id, where?:'local'\|'cloud', mode?:'dry-run'\|'apply', olderThanMs?:number, passphrase?:string }` | `{ ok, jobId }`（默认 dry-run）；job 结果 `{ checked, broken:[sha], repaired:[sha], unrepairable:[string] }` |
| POST | `/materialize` | `{ id, outPath?:string }` | `{ ok, path, bytes }`（本地 blob 重组为明文 tar.gz） |
| GET | `/keypair` | — | `{ ok, publicKey, fingerprint }` |
| POST | `/keypair/rotate` | — | `{ ok, publicKey, fingerprint }` |
| POST | `/remote/test` | `{ remote?:object }` | `{ ok, latencyMs, remoteRoot, writable, freeBytes, sftpVersion }` |
| GET | `/logs?lines=200` | — | `{ ok, lines:[string] }` |
| POST | `/datadir` | `{ path:string }` | `{ ok, from, to, copied, bytes, oldKept, restartRequired }`；目标在 `~/.dsh` 内、或目标已有同名条目时 4xx |
| POST | `/system/restart` | `{ delaySeconds?:number }`（默认 2） | `{ ok, scriptPath, logPath, exePath, source, delaySeconds }`；推断不出可执行文件时 409 `RESTART_TARGET_UNKNOWN`（提示填配置 `restartExePath`） |
| GET | `/policy` | — | `{ ok, found, source:'policy'\|'local'\|'unreachable', cloudRetention, graceMinutes, version, updatedAt, updatedBy, error, localFallback }` |
| PUT | `/policy` | `{ cloudRetention, graceMinutes, expectedVersion }` | 与 GET 同形；`expectedVersion` 不符返回 409 `POLICY_CONFLICT`（响应带 `current`）；`cloudRetention` 夹取 1–365（与本机 `cloudRetention` 范围一致）、`graceMinutes` 夹取 0–1440（默认 30） |

**Job**：单任务槽位。`aborted` 为真表示循环收到中断信号（看门狗判死或用户取消）——只改 `state` 不置该标记时循环仍在跑，会造成两个任务并行。

```json
{ "id": "job-...", "type": "backup|restore|repair", "state": "running|done|failed|cancelled",
  "phase": "scan|hash|upload|manifest|prune|download|verify|extract|safety",
  "percent": 42, "message": "上传 12/261", "startedAt": 1796300403120,
  "updatedAt": 1796300405120, "aborted": false,
  "finishedAt": 0, "result": {}, "error": "" }
```

`POST /restore` 的 `mode:'apply'` 必须带 `confirm:'RESTORE'`，否则 400。
**本次交付不执行恢复**：UI 按钮存在、可发 dry-run，apply 需用户二次确认（输入 `RESTORE`）。

**三段式 apply**：① 预下载并校验全部 blob（**不写 `dshHome`**）→ ② 落 `kind:'pre-restore'` 快照 → ③ 纯本地回填（不再联网）。①或②失败即报错停下，`dshHome` 不动。

**磁盘预检（仅 `mode:'apply'`）**：按清单算出**尚未在本地**的 blob 总字节，与数据目录所在卷可用空间比较并留 64 MB 余量；不够返回 **507**，报错里带「还需要下载 X MB / 只剩 Y MB」。

**活跃会话不再拦截（0.1.14 起）**：`apply` 仍会统计最近 `restoreActiveWindowMinutes`（默认 10）分钟内被写过的会话文件，但只把数量回填为结果的 `liveSessions` 作提示——**不返回 409，也不要求用户确认**；请求体里的 `acknowledgeActiveSessions` 保留但已无作用。原因是运行中的 DSH 并不锁这些文件，真正的风险是它对**当前打开的会话**仍按旧偏移继续追加写、把刚回填的文件尾部写乱——所以正确做法是**恢复后立即重启 DSH**。

**一键重启**：`POST /system/restart { delaySeconds? }` 写 `<dataDir>/restart-dsh.ps1`，用 `cmd /c start /b powershell …` 放出去（**不 detached**，见 §7）并以隐藏窗口运行：按 exe 路径结束相关进程 → 等待退出（上限 40 秒）→ 清 `ELECTRON_RUN_AS_NODE` → `Start-Process` 拉起 GUI；日志写 `<dataDir>/logs/restart.log`。脚本第一行即写 `restart helper start`，插件据此**校验助手真的执行了**，校验不到就报错而不是谎报成功。返回 `{ ok, scriptPath, logPath, exePath, source, delaySeconds }`；推断不出可执行文件时 409 `RESTART_TARGET_UNKNOWN`，此时填配置 `restartExePath`。

**错误码**：

| 状态码 | `code` | 触发 |
|---|---|---|
| 507 | `ENOSPC_PREFLIGHT` | 磁盘预检不通过（空间不足） |
| 409 | `RESTART_TARGET_UNKNOWN` | `POST /system/restart` 推断不出 DSH 可执行文件，需填配置 `restartExePath` |
| 400 | — | `apply` 缺 `confirm:'RESTORE'`；或 `POST /job/cancel` 时没有运行中任务 |

**任务可中止**：`POST /job/cancel` 把运行中的任务置为 `cancelled` 并释放任务槽，下一次备份/恢复不再被 409 挡住。

**异常守护（`guard`）**：`GET /status` 的 `guard` 字段只承载告警信息（是否触发、最近一次告警原因与时间）；守护**不写 `~/.dsh`、不自动恢复、不自动删除**，任何恢复仍只能由 `POST /restore` 显式发起。

**`POST /datadir`**：迁移的是数据目录（`local/`、`keys/`、`logs/`、`state.json`），`config.json` 留在配置根不动；旧目录保留、重启后生效（见 §3）。

---

## 6. 浏览器半边（`lib/client.js`）要求

模块外壳与本地其它插件一致：

```js
window.__ModuleLoader__.load({ id: "dsh-cloud-recover", factory: (require) => { /* ... */ return module.exports } })
```

页面后端的基址写死在浏览器半边（`http://127.0.0.1:39070`）。改 `config.port` 时必须同步改
`lib/client.js` 的 `PANEL` 常量，否则页面读不到数据源；默认保持 39070 即可。

注册（与 `D:\\Program\\QQ-Bot-Class\\dsh-bot\\plugin\\lib\\client.js:1017-1026` 同形）：

```js
exports.inject = ["slots"]
exports.apply = function (ctx) {
  ctx.slots.inject("sidebar.panellist", function () {
    const off = ctx.slots.register({ name: "sidebar.panellist", id: "cloud-recover", order: 118, label: function () { return "云端备份" } }, SidebarIcon)
    return function () { off() }
  })
  ctx.slots.inject("main", function () {
    const off = ctx.slots.register({ name: "main", key: "cloud-recover", order: 118, label: function () { return "云端备份" } }, CloudRecoverPage)
    return function () { off() }
  })
}
```

页面（单页 + 分段）必须包含：

1. **概览**：下次自动备份时间、上次快照（类型/时间/大小）、本地快照数与占用、云端连接状态、当前任务进度条。
2. **手动备份按钮**：`POST /backup {kind:'manual'}`，running 时禁用并显示阶段与百分比（轮询 `GET /job` 1s）。
3. **快照列表**：本地 + 云端两张表，列 = 时间、类型(auto/manual)、会话数、工作区、插件数、任务数、大小、加密、操作（下载校验 `dry-run` / 恢复 / 删除）。云端不可达时展示 `cloudError` 而不是空表。 两张表**默认收起、只显示最新 2 条（最新在前）**，标题行右侧各有「展开全部 N 条 / 收起」按钮独立控制；快照不足 2 条时按实际数量显示，不报错、不留空位（0.2.0 起）。
4. **设置**：自动备份时间(`time`)、开关、补跑、本地/云端保留条数、上传开关、内容集开关（含附件/皮肤/密钥/凭据）、远端 host/port/user/认证方式/密钥路径或密码/远端目录、加密开关与口令、密钥公钥展示与轮换、“测试连接”按钮（`POST /remote/test`）、保存（`PUT /config`）。
5. **恢复区**：说明本次交付未执行恢复；`dry-run` 按钮；`apply` 需勾选确认框 + 输入 `RESTORE` 才可点，点击前弹出二次确认文案。
6. **日志尾巴**：`GET /logs?lines=120`，可暂停刷新。

样式与宿主一致：内联样式 + `var(--dsw-alias-*)` 变量（参考 qq-bridge 的 `T` 表），
不注入 `<style>`；页面容器 `overflow:auto`、`maxWidth: 860`。

---

## 7. 硬约束

- 控制 API 只监听 `127.0.0.1`；不得对外暴露。
- `apply` 分三段：**① 预下载并校验全部 blob（不写 dshHome）→ ② 落 pre-restore 快照 → ③ 纯本地回填**；
  下载阶段失败必须报错且不触碰 dshHome。
- 任何 `apply` 恢复前必须先落一份 `kind: 'pre-restore'` 的本地快照（内容寻址去重），
  其结果 id 回给调用方；并把 manifest 的 `files[].p` 限制在 `dshHome` 之内（拒绝 `..` 与绝对路径）。
- `apply` 只**覆盖**快照里出现的路径，不删除磁盘上的多余文件；因此 `restorePruneExtraneous`（默认开）在写完后把
  "磁盘上有、清单里没有"的文件**移入** `<dataDir>/restore-trash/<快照 id>/`（按相对路径保留层级），让恢复真正
  回到快照状态。枚举必须使用与快照**完全相同**的 scope 规则（`node_modules` / `attachments` / `runtimes` 之类
  永不触碰）；清单为空时直接跳过，防止误清空。结果字段 `extraneousMoved` / `extraneousTrash`。
- 上传必须跳过远端已存在 blob，保证增量；写入必须是原子的（先 `.part` 再 `rename`），
  否则中断会留下被截断但"名字存在"的 blob；`rename` 之后必须 `stat` 比对远端字节数与本地大小，
  不一致就删掉远端文件并报错，绝不把大小不符的 blob 记成已上传。
- 每次远端调用都必须有超时（普通 120 秒 / 传输 30 分钟）；任务 15 分钟无进展视为死亡并释放任务槽。
- `apply` 进入写盘之前必须做磁盘预检（未在本地 blob 总字节 + 64 MB 余量 > 卷可用空间 → 507）；
  预检不通过时不得触碰 `dshHome`。
- `apply` **不因活跃会话而拒绝**：只把 `restoreActiveWindowMinutes` 内被写过的会话数回填为结果的 `liveSessions`
  作提示。原因是运行中的 DSH 并不锁这些文件，真正的风险是它对当前打开的会话仍按旧偏移追加写；因此
  **恢复成功后必须立即重启 DSH**（`POST /system/restart` 或手动重启），否则被回填的文件尾部可能被写乱。
- 运行中的任务必须可被 `POST /job/cancel` 中止（`Job.state: 'cancelled'`），中止后立即释放单任务槽。
- 重启助手**不得**用 detached 启动：Windows 上它走 DETACHED_PROCESS，powershell 5.1 在该状态下会直接
  exit 0、根本不执行脚本。必须 `cmd /c start /b powershell …`（非 detached），并在启动后校验日志里出现
  `restart helper start`，校验不到就报错，不能谎报成功。
- 清理孤儿文件必须**移动**而非删除：目标 `<dataDir>/restore-trash/<快照 id>/` 保留相对路径层级，任何情况下
  不得直接删掉文件。`preRestoreSnapshot: false` 时不落安全快照、结果里 `preRestoreSnapshot` 为 `null`（代价：
  全量扫描 + 落盘要几十秒，且可能在 `localRetention` 边界触发本地清理）。
- 清理（prune）只删本插件命名空间内的 `snapshots/*.json` 与不被任何保留清单引用的 `store/*`。
- 云端保留策略以**服务器上的 `policy.json`** 为准（`{ schema:1, version, cloudRetention, graceMinutes, updatedAt, updatedBy:{host,dshHome} }`），
  三条语义：① **首次不自动创建**——读不到就沿用本机 `config.cloudRetention`（`source: 'local'`），直到有人显式保存；
  ② **读不到就跳过清理**（`source: 'unreachable'`），绝不用默认值去删别人的快照；③ 写入带版本校验
  （`expectedVersion` 不符 → 409 `POLICY_CONFLICT`，响应带 `current`），避免两台机器静默互相覆盖。
- prune 必须尊重**宽限期**：比 `graceMinutes`（默认 30，范围 0–1440）更新的快照不删——A 刚上传、B 立刻按旧策略
  跑清理也不会删掉它；`pruneCloud` 的返回值带 `retention` 与 `protectedByGrace`。
- **首屏读缓存 30 秒**：云端快照列表（§§/snapshots§§ 的 cloud 部分）与云端策略读取（§§/policy§§、§§/status.policy§§）各缓存 30 秒，避免侧栏每次打开都走一串 SFTP 往返；**上传、删除快照、修改策略、修复任务都会立即作废缓存**。§§/status§§ 的远端探测沿用同一 30 秒缓存。
- **本机设置不上云**：`localRetention`（本机磁盘留几份）、`blobCacheTtlHours`、内容集范围等仍留在各机自己的配置里，
  它们描述的是本机资源而不是共享状态；`cloudRetention` 只作为首次/离线回退值。
- 临时 blob 清理（`blobCacheTtlHours`，单位小时，默认 1，范围 1–720）有三类保护，任一成立就整轮跳过：
  **有任务在运行**（blob 可能正被读取）、**本地库存在 `.download-*.part`**（有下载正在进行）、**未超过 TTL**。
  只处理 `local/store` 下**未被任何本地清单引用**的过期 blob。TTL 从**最后一次使用**起算，而不是从下载完成
  起算：校验或恢复时从本地库读到某个 blob 会把它的 mtime 刷新到当前，所以"校验完放几小时再恢复"不会被
  当成过期。`local/snapshots/`、`pre-restore` 快照与云端归档**永不**因此被删。触发时机：启动时立即补扫
  一次（覆盖"DSH 没开、期间已过期"的情况），之后心跳每 5 分钟试一次。
- 旧配置键 `blobCacheTtlMinutes` 必须自动迁移到 `blobCacheTtlHours`（`ceil(分钟 / 60)`，最小 1），
  迁移后删除旧键；用户无需手动改配置。
- 加密参数必须**跨快照稳定**：`encryption.kdfSalt` 在首次加密上传时生成并写入配置，此后所有快照共用同一个
  salt，每份清单也记录同一个值。原因是 blob 按内容哈希**共享**——后一份快照引用前一份已上传的 blob 时，若清单
  只记自己的 salt，那些旧 blob 就解不开。0.1.7 及之前每份快照各自 `newSalt()`，正是"恢复时报解密失败"的成因。
- 恢复必须支持**多 salt 回退**：以清单自己的 salt 优先，再依次尝试所有已知 salt（`encryption.knownSalts`
  加上本地与云端清单里出现过的 salt）；用历史 salt 解开的 blob 计入恢复结果的 `legacyBlobs`，并在日志里注明。
- salt 记忆必须持久化：`encryption.knownSalts` 记录所有见过的 salt 并写回配置——老清单迟早会被保留策略清掉，
  届时只能靠这份记忆解开仍在被引用的老 blob。
- 不读取、不依赖任何其它插件的内部状态；不修改参考实现 `D:/Program/QQ-Bot-Class/dsh-bot/plugin`。
