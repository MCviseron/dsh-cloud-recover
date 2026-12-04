# Changelog

本项目的所有重要变更都记录在这里。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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

[0.1.1]: https://github.com/MCviseron/dsh-cloud-recover/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/MCviseron/dsh-cloud-recover/releases/tag/v0.1.0
