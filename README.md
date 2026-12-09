# dsh-cloud-recover

> 给 DeepSeek Harness 的 `~/.dsh` 做「内容寻址快照 + 加密异地 SFTP 备份 + 一键恢复」的插件。

`dsh-cloud-recover` 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的灾备插件：每天定时（也可以随手点一下）把 `~/.dsh` 里真正重要的那部分——会话全文、`storages`、profile 配置、插件数据——打成快照，按内容哈希去重后加密上传到**你自己的 SSH 主机**；哪天 DSH 起不来、或者数据被误删，再从本地或云端快照恢复回来。

**不需要域名，不需要证书，不需要备案，也不需要任何云厂商账号。** 只要有一台能 SSH 登录的服务器，1 核 1G 的小机器就够用。

简体中文 · [English](./README.en.md)

## ✨ 特性

- 🗓️ **每日自动快照**：本机时间 `HH:MM`（默认 `22:00`）跑一次；DSH 启动时若发现今天该跑还没跑，会**补跑一次**。
- 🖐️ **手动备份按钮**：侧栏页面点一下就生成 `kind: manual` 快照；同一时刻只有一个任务槽位，重复点击返回 409。
- 📖 **边用边备份**：备份只读——不锁文件、不暂停会话、也不等你空闲；最坏只丢当轮末尾一点点，个别文件读不了也不毁整份快照。详见 [docs/FAQ.md](./docs/FAQ.md)「备份的时候我正在跑会话，会不会卡住或出问题？」。
- 🧬 **内容寻址增量**：blob 以内容 sha256 命名，同样的内容永远只存/只传一份；上传前用 SFTP `stat` 探测远端已有 blob 并跳过。
- 🔐 **云端内容加密**：AES-256-GCM 分块封装 + `scrypt` 派生密钥（每次快照独立 salt，参数记在清单里）。
- 🖥️ **侧栏一级页面**：概览、手动备份、本地/云端快照两张表、设置、恢复区、日志尾巴，一个页面全包。
- ☁️ **自建云端**：任意装了 OpenSSH 的主机，认证方式支持 ed25519 密钥（插件可自生成）与密码。
- ♻️ **一键恢复**：先 `dry-run` 下载 + 解密 + 校验（不写任何文件）；`apply` 前自动落一份 kind 为 `pre-restore` 的**普通本地快照**（内容寻址去重，通常几乎不额外占空间），其 id 出现在恢复结果的 `preRestoreSnapshot` 字段里——要回退，就用同一套恢复/导出路径对那份快照操作。
- 🧯 **恢复成功后自动重启（可关）**：`apply` 走三段式（先下齐并校验 blob → 落 `pre-restore` 快照 → 纯本地回填），**不再因"有会话正在写"拦截**（结果里的 `liveSessions` 只是提示）；`autoRestartAfterRestore`（默认开）会在成功后安排 3 秒后重启，走 `POST /system/restart` 同一套机制——`cmd /c start /b powershell …`（**不 detached**）无控制台窗口地结束进程再拉起 GUI，并校验助手真的写了日志（结果给 `autoRestart` / `autoRestartError`；推断不出可执行文件时填 `restartExePath`）。磁盘放不下要下载的 blob 仍返回 **507**（留 64 MB 余量），正在跑的备份/恢复可用 `POST /job/cancel` 中止。
- 🧺 **恢复是覆盖式 + 孤儿文件移入回收目录（可关）**：`apply` 只覆盖清单里出现的路径，快照之后多出来的文件会被**移入** `<dataDir>/restore-trash/<快照 id>/`（按相对路径保留层级，不是删除），枚举用与快照完全相同的 scope 规则、清单为空时跳过；结果给 `extraneousMoved` / `extraneousTrash`，关掉用 `restorePruneExtraneous`。安全快照也可关（`preRestoreSnapshot`，关掉时结果为 `null`）。
- 🗂️ **快照列表折叠**：本地与云端两张表默认收起、只显示最新 2 条（最新在前），标题右侧各有「展开全部 N 条 / 收起」按钮独立控制；不足 2 条按实际数量显示。
- 📤 **上传断网自动重试 + 补传漏传的快照**：瞬时网络错误指数退避重试（`uploadRetries`）；`upload --id <快照>`（或 `POST /upload`、侧栏本地未上传快照行的「补传」按钮）把"本地有、云端漏清单"的那天补传上云。
- 🧹 **保留策略**：本地 14 份、云端 30 份（可改），超出按清单清理本插件命名空间内的对象。
- 🧾 **云端保留策略（`policy.json`，带版本校验与宽限期）**：保留份数与宽限期存在服务器上、连同一台服务器的机器共享——写入带 `expectedVersion`（冲突返回 409 `POLICY_CONFLICT`），首次不自动创建（沿用本机值），读不到就跳过清理；比 `graceMinutes`（默认 30 分钟）更新的快照不会被别人的清理删掉。`localRetention`、缓存 TTL、内容范围仍留在各机自己的配置里。
- 🗄️ **临时缓存自动回收**：为校验/恢复临时下载、且**没有任何本地快照引用**的 blob，闲置 `blobCacheTtlHours`（默认 **1 小时**，可配 1–720）后自动清理；TTL 从**最后一次使用**起算（读命中会刷新 mtime），有任务在跑或有下载在进行时整轮跳过，只删 `local/store` 下无引用的过期 blob——快照与云端归档永不因此被删。老配置无需手动改：旧键 `blobCacheTtlMinutes` 会自动按 `ceil(分钟 / 60)`、最小 1 小时迁移。
- 💽 **数据目录可迁移**：`config.json`（含口令）固定在 `%USERPROFILE%\dsh-cloud-recover`，`keys/`、`local/`、`logs/`、`state.json` 可用 `POST /datadir` 整体挪到另一块盘（旧目录不删、重启生效）。
- 🛟 **异常守护（只告警）**：会话数从 ≥5 掉到 0、插件数从 ≥3 掉到 0、或 `profiles/<profile>/package.json` 消失时在侧栏告警（30 分钟内只报一次）；**不写 `~/.dsh`、不自动恢复、不自动删除**。
- 🧰 **CLI 兜底**：DSH 没起来也能用 `scripts/dcr.mjs`（`dsh-cloud-recover` 命令）做 `list / materialize / restore`。
- 🎛️ **范围可裁剪**：附件、皮肤、`node_modules`、`dsh-runtimes` 默认**不**备份（合计约 650 MB），需要时再逐项打开。
- 🔒 **控制面不外露**：本机回环 HTTP API 只监听 `127.0.0.1`。

## 📸 截图

> 截图待补。本仓库暂无界面截图；装好后侧栏「云端备份」即为此页面。

| 概览 + 手动备份 | 本地/云端快照列表 | 设置与恢复区 |
| --- | --- | --- |
| 截图待补 | 截图待补 | 截图待补 |

## 📦 安装

### 前置依赖

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（含 Web GUI）
- Node.js `^22.19.0 || >=24`
- pnpm `10.x`
- 一台可 SSH 登录的服务器（**可选**：只做本地快照时不需要）

### link 安装（推荐用于源码/本地开发）

进入你要装插件的 profile 目录，把本仓库以 `link:` 方式加入依赖：

```sh
# 1) 进入 profile 目录（以 desktop profile 为例；PowerShell 用 cd "$env:USERPROFILE\.dsh\profiles\desktop"）
cd "$USERPROFILE/.dsh/profiles/desktop"

# 2) 以 link 方式安装本仓库
pnpm add dsh-cloud-recover@link:D:/Program/DSH-Plugin-Class/dsh-cloud-recover
```

> **依赖名必须写成裸包名 `dsh-cloud-recover`**，与仓库 `package.json` 的 `name` 完全一致。
> 写成 `@scope/dsh-cloud-recover` 或另起别名，DSH 就找不到包内声明的 `dsh.bundle.patch`。

### 登记到 profile roster

仓库自带 `cordis.patch.yml`，并由 `package.json` 的 `dsh.bundle.patch` 声明；DSH 装载插件时会自动应用它，插入的行是：

```yaml
- insert:
    - id: cloud-recover
      name: 'dsh-cloud-recover'
      config:
        enabled: true
        port: 39070
        scheduleEnabled: true
        backupTime: '22:00'
        uploadEnabled: true
```

如果你手工维护 profile 的 `cordis.patch.yml`，把上面这段原样插进去即可：`id` 必须是插件 id `cloud-recover`，`name` 必须是包名 `dsh-cloud-recover`，`config` 里的键即本页[配置表](#️-配置)的初始值（之后以 `<dataDir>/config.json` 为准）。

### 刷新 GUI

重载 Web GUI（`Ctrl+R`，或重启 `dsh web`）。侧栏出现「云端备份」图标即为装载成功；点开是「概览 / 备份 / 快照 / 设置 / 恢复 / 日志」分段页面。

### 卸载

```sh
cd "$USERPROFILE/.dsh/profiles/desktop"
pnpm remove dsh-cloud-recover
```

刷新 GUI 即可。注意：卸载**不会**删除数据目录与本地快照（见[数据布局](#-数据布局)），需要时手动清理。

## 🚀 快速开始

目标：**10 分钟内拿到一份本地快照，再把它加密送上你自己的服务器。**

1. **先做一次纯本地备份**（不配远端也能跑）：侧栏「云端备份」→ 点「立即备份」→ 进度条走完，本地列表出现 `snap-YYYYMMDD-HHMMSS`（类型 `manual`）。
2. **填远端**：设置里填 `remote.host` / `remote.port` / `remote.user` / `remote.authMode` / `remote.root`，保存后页面顶部「云端连接」应变为可达。
3. **建立信任**：先按 [docs/SERVER-SETUP.md](./docs/SERVER-SETUP.md) 把设置页展示的公钥贴到服务器 `~/.ssh/authorized_keys`。
4. **测试连接**：点「测试连接」，返回 `writable: true` 且有 `freeBytes` 才算真的通（这一步同时验证了「能写」与「还剩多少空间」）。
5. **再备份一次**（`uploadEnabled` 为开）：云端列表出现同一个快照 id，`加密` 列变为「是」。
6. **校验**：本地与云端两条记录的 `files` 与 `bytes` 应一致；在恢复区对云端快照点 `dry-run`，它会下载 + 解密 + 校验全部 blob，但**不写任何文件**。

## ☁️ 云端配置指引

服务器侧只需要两样东西：**OpenSSH（含 SFTP 子系统）** 和一个**可写目录**。

- 远端布局：`<remote.root>/store/<ab>/<sha256>.dcr` 与 `<remote.root>/snapshots/<id>.json`。
- 推荐用 ed25519 密钥：插件首次启动就在数据目录生成密钥对，把公钥贴进 `~/.ssh/authorized_keys` 即可；密码方式保留为兼容路径。
- **不需要域名、证书或备案**：SFTP 走 SSH 端口（默认 22，也可以自定义），不是 HTTP 服务。

完整步骤（建目录、贴公钥、权限、磁盘水位、防火墙、校验）见 **[docs/SERVER-SETUP.md](./docs/SERVER-SETUP.md)**。

## ♻️ 恢复指引

恢复链路是「**最近快照清单 + 增量 blob**」：清单告诉你每个文件原本的相对路径与内容哈希，blob 仓库里按哈希取回内容，缺一个就组不出文件。两条路径：

- **插件侧一键恢复**（DSH 正常运行时）：恢复区先 `dry-run`，再 `apply`（需勾选确认框并输入 `RESTORE`）。
- **DSH 起不来时**：用 CLI `scripts/dcr.mjs`（`list` / `materialize` / `restore`），不依赖 Host 进程。

必须记住的几点：`apply` 前会先落一份 kind 为 `pre-restore` 的本地快照（内容寻址去重，通常几乎不额外占空间），快照 id 记在恢复结果的 `preRestoreSnapshot` 字段里；要回退就对那份快照再走一遍恢复/导出（`dsh-cloud-recover list` 能看到它，用它的 id）；恢复**只写清单里列出的路径**，快照里没有的额外文件不会被删除；**恢复完必须重启 DSH**。

> **本次交付没有执行过任何恢复**：页面按钮、dry-run 与 CLI 都已就位，但 0.1.0 的交付过程里没有对真实数据跑过任何 `apply`。

详细步骤、CLI 用法与风险点见 **[docs/RESTORE.md](./docs/RESTORE.md)**。

## ⚙️ 配置

配置文件是 `<dataDir>/config.json`；profile 行的 `config` 只提供初值。默认值与契约一致（见 [docs/CONTRACT.md](./docs/CONTRACT.md) §2，`lib/config.js` 为唯一权威）：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `version` | `1` | 配置文件版本 |
| `enabled` | `true` | 整插件开关 |
| `port` | `39070` | 回环控制 API 端口（只监听 `127.0.0.1`） |
| `token` | 空 | 非空时要求请求头 `x-recover-token` |
| `scheduleEnabled` | `true` | 每日自动备份开关 |
| `backupTime` | `'22:00'` | 每日备份时间，本机时间 `HH:MM` |
| `catchUp` | `true` | 启动时若今天该跑还没跑，补一次 |
| `localRetention` | `14` | 本地快照保留条数 |
| `cloudRetention` | `30` | 云端快照保留条数 |
| `uploadEnabled` | `true` | 生成快照后是否上传云端 |
| `emergencyGuard` | `false` | 异常守护：只告警，不写 `~/.dsh`、不自动恢复、不自动删除 |
| `scopes.sessions` | `true` | `~/.dsh/sessions`（会话全文） |
| `scopes.storages` | `true` | `~/.dsh/storages`（workspace / schedule / 缓存） |
| `scopes.profilesConfig` | `true` | `profiles/<p>/` 下的 `package.json`、`cordis.patch.yml`、`pnpm-lock.yaml` |
| `scopes.rootFiles` | `true` | `~/.dsh` 根级小文件（`*.json`、`.anonymous-user-id`、`.dshw-*`） |
| `scopes.credentials` | `true` | `.credentials.yaml`（可关；见[安全说明](#-安全说明)） |
| `scopes.pluginData` | `true` | 插件数据（`*-plugin`、`task-board`、`.agent-presets`、`dsh-usage`、`llm-deepseek`） |
| `scopes.attachments` | `false` | `~/.dsh/attachments`（约 189 MB） |
| `scopes.skins` | `false` | `skin-center` + `skins`（约 314 MB） |
| `scopes.nodeModules` | `false` | `profiles/<p>/node_modules`（约 152 MB，可 `pnpm` 重装） |
| `scopes.runtimes` | `false` | `dsh-runtimes`（约 89 MB，可重下） |
| `remote.host` | 空 | 远端主机 |
| `remote.port` | `22` | SSH/SFTP 端口 |
| `remote.user` | `'root'` | 登录账号 |
| `remote.authMode` | `'key'` | `'key'` 或 `'password'` |
| `remote.keyPath` | 空 | 空 = 用插件自生成密钥 `<dataDir>/keys/id_ed25519` |
| `remote.password` | 空 | 仅 `authMode === 'password'` 时使用 |
| `remote.root` | `'dsh-backups'` | 远端相对 `$HOME` 的目录 |
| `encryption.enabled` | `true` | 云端内容加密（本地始终明文） |
| `encryption.passphrase` | 空 | 存于本机 `config.json`（`0600`）——取舍见 [SECURITY.md](./SECURITY.md) |
| `encryption.passphraseEnv` | 空 | 非空则优先读该环境变量 |
| `dshHome` | 空 | 空 = `process.env.DSH_HOME ?? ~/.dsh` |
| `dataDir` | 空 | 空 = `%USERPROFILE%\dsh-cloud-recover`（刻意不在 `~/.dsh` 内）；`local/`、`keys/`、`logs/`、`state.json` 可经 `POST /datadir` 迁到别的盘，`config.json` 固定不动 |
| `profile` | 空 | 空 = `'desktop'` |

**脱敏**：`GET /status`、`GET /config` 里 `remote.password` 与 `encryption.passphrase` 一律返回空串，只给布尔位 `remote.passwordSet` / `encryption.passphraseSet`；`PUT /config` 收到空串表示「保持不变」，收到 `null` 或 `'-'` 表示清空。

## 🗂️ 数据布局

本机分两块：**配置根固定、数据目录可迁移**。

配置根（固定）`%USERPROFILE%\dsh-cloud-recover\` 只放 `config.json`（配置与口令，`0600`）——迁移数据目录时它不动。

数据目录 `<dataDir>`（默认与配置根同路径，**不在 `~/.dsh` 内**，避免快照和它要救的数据同归于尽）：

```text
keys/id_ed25519  keys/id_ed25519.pub     # ed25519，首次启动生成，0600
local/store/<ab>/<sha256>                # 明文 blob，按内容寻址去重
local/snapshots/<id>.json                # 清单（含 apply 前自动落下的 kind: pre-restore 快照）
logs/recover.log                         # 滚动日志（最近 2000 行）
state.json                               # 运行状态与守护节流
```

**迁移到另一块盘**：`POST /datadir { path }` 把数据目录整体复制过去，返回 `{ ok, from, to, copied, bytes, oldKept, restartRequired }`——旧目录**不删**、**重启 Host 后生效**（`oldKept` / `restartRequired`）；拒绝放进 `~/.dsh`，拒绝覆盖目标已有的同名条目。整盘故障、或整用户目录被清空时，同盘的"备份"会一起没，所以数据目录值得单独放一块盘。

云端 `<remote.root>`（相对远端 `$HOME`）：

```text
store/<ab>/<sha256>.dcr                  # AES-256-GCM 加密 blob
snapshots/<id>.json                      # 清单（明文元数据，内容加密）
```

快照 id 形如 `snap-YYYYMMDD-HHMMSS`（本机时间）。清单里 `files[].p` 是相对 `dshHome` 的正斜杠路径，`h` 是内容 sha256，另有字节数与 mtime——**清单明文只含路径与哈希**，可不解密就列出云端条目；会话正文与凭据则在 blob 里，是密文。

## 📁 目录结构

```text
dsh-cloud-recover/
├── lib/
│   ├── index.js        # Host 入口：name / DEFAULT_CONFIG / apply(ctx)
│   ├── config.js       # 配置加载、默认值、脱敏、时间解析
│   ├── crypto.js       # scrypt 派生 + AES-256-GCM 分块封装
│   ├── stats.js        # 扫描 DSH 状态：会话/工作区/插件/任务数 + 内容集
│   ├── store.js        # 本地快照仓库（blob 去重 + manifest）
│   ├── transport.js    # ssh2 SFTP：连接/上传/列举/下载/删除/探测
│   ├── archive.js      # 快照构建、上传、保留策略、清理
│   ├── restore.js      # 恢复：dry-run / apply（写文件前先落一份 pre-restore 快照）
│   ├── server.js       # 回环 HTTP API
│   ├── scheduler.js    # 每日定时 + 错过补跑
│   └── client.js       # 浏览器半边：侧栏按钮 + 一级页面
├── scripts/dcr.mjs     # CLI：DSH 没起来也能 list / materialize / restore
├── docs/               # CONTRACT / SERVER-SETUP / CLIENT-SETUP / RESTORE / FAQ
├── cordis.patch.yml    # profile roster 行（id: cloud-recover）
└── package.json
```

各文件的具体实现细节以源码为准（例如 `lib/transport.js`、`lib/crypto.js`），本页只描述契约规定的形状。

## ❓ 常见问题

- **一定要云服务器吗？** 不一定，只做本地快照也能用；异地才是快照真正的价值。
- **要域名 / 证书 / 备案吗？** 都不需要，走 SSH/SFTP，不是 HTTP。
- **会备份附件和皮肤吗？** 默认不（合计约 650 MB），可在内容集里逐项打开。
- **卸载会删快照吗？** 不会，数据目录独立于 `~/.dsh`。

更多（口令忘了、换机器、端口被占、云端不可达、磁盘要多少）见 **[docs/FAQ.md](./docs/FAQ.md)**。

发布流程见 **[docs/RELEASING.md](./docs/RELEASING.md)**（首发手工、之后打 tag 由 GitHub Actions 自动发）。

其它文档：[docs/CONTRACT.md](./docs/CONTRACT.md)（冻结契约，唯一权威）、[docs/SERVER-SETUP.md](./docs/SERVER-SETUP.md)、[docs/CLIENT-SETUP.md](./docs/CLIENT-SETUP.md)、[docs/RESTORE.md](./docs/RESTORE.md)、[SECURITY.md](./SECURITY.md)、[CONTRIBUTING.md](./CONTRIBUTING.md)、[CHANGELOG.md](./CHANGELOG.md)。

## 🔒 安全说明

- **端到端自持**：快照内容在离开本机前就加密（AES-256-GCM + `scrypt`），服务器只存密文与明文清单，运维方看不到会话正文。
- **明文清单是有意的取舍**：路径与哈希明文，换来「不下载就能列出云端条目」；文件名本身会暴露目录结构与大致用量。
- **口令存在本机 `config.json`（`0600`）**：换来无人值守的每日备份；对共享机器或云盘同步目录不适用时可改用 `encryption.passphraseEnv` 从环境变量读。
- **控制面只监听 `127.0.0.1`**，不对外暴露；需要时用 `token` 再加一道 `x-recover-token`。
- **SFTP 凭据建议用密钥**（ed25519），密码方式仅作兼容；服务器侧建议用专用账号并限制备份根权限。
- **不要把你的云厂商 API 密钥粘进任何插件配置**——本插件只需要 SSH 登录凭据，其它密钥与它无关。
- **0.1.8 修复了加密 salt 的跨快照不一致**：此前每份快照各自生成 KDF salt，而 blob 按内容哈希共享，引用旧 blob 的那部分会解不开（报"解密失败：口令错误或文件损坏"）。现在 salt 固定在 `encryption.kdfSalt`，并用 `encryption.knownSalts` 做多 salt 回退；**升级后无需重新上传**，重新执行恢复即可。

细节见 [SECURITY.md](./SECURITY.md)。

## 📄 许可

[Apache-2.0](./LICENSE)
