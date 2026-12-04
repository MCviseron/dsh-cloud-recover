# 安全说明

本文件描述 `dsh-cloud-recover` 的安全模型、明确的取舍，以及漏洞报告方式。它不含任何真实凭据；也请**不要**在公开 Issue 里粘贴你自己的凭据。

## 威胁模型

插件要保护的是 `~/.dsh` 里的内容（会话全文、`storages`、profile 配置、插件数据，可选 `.credentials.yaml`）。它假设：

- **你的电脑是可信的**：本机数据目录、`config.json`、私钥都在你的控制下；
- **服务器不完全可信**：可能是租来的 VPS、多人共用的机器，或只是"别人的硬盘"；
- **传输通道是 SSH**：SFTP 走 ssh2，服务器主机密钥与登录凭据由 SSH 负责。

不在保护范围内的：本机被完全控制（那时明文 `local/store/` 与 `config.json` 里的口令都可读）、以及服务器侧的可用性（对方删库/关机能让你少一份异地副本，但不会泄露明文内容）。

## 1. 内容加密：AES-256-GCM + scrypt

- 上传到云端的 blob 在**离开本机之前**加密：AES-256-GCM 分块封装（`lib/crypto.js`）。
- 密钥由口令经 **scrypt** 派生，每个快照使用独立 salt，参数记录在清单的 `encryption` 字段里：`{ enabled, kdf: "scrypt", salt, N: 32768, r: 8, p: 1 }`（见 [CONTRACT.md](./CONTRACT.md) §4）。
- 云端只存两种东西：`.dcr` 密文 blob 与 `.json` 明文清单。
- **本地副本始终明文**（`local/store/`）。这是刻意的：本地要能随时 dry-run、materialize、跨机器搬运，加密只负责"离开本机之后"。所以本机的磁盘加密/账户权限才是本地副本的第一道防线。

## 2. 清单明文：只含路径与哈希

清单（`snapshots/<id>.json`）是明文，字段只有：

- `files[].p`：相对 `dshHome` 的路径（正斜杠）；
- `files[].h`：内容 sha256；`s`：字节数；`m`：mtime（epoch 秒）；
- 以及快照 id、类型、时间、`scopes`、`stats`、`encryption` 参数、`totals`。

**取舍写明**：换来的是"不下载、不解密就能列出云端有哪几份快照、各含多少文件"；代价是**文件名与目录结构、文件大小、快照节奏对服务器可见**。会话正文、`.credentials.yaml` 等实际内容在 blob 里，是密文。若你的文件名本身敏感，请重命名源文件或不要用这个插件。

## 3. 口令的存放：本机 `config.json`（0600）

两个选项，取舍不同：

| 方式 | 键 | 优点 | 风险 |
| --- | --- | --- | --- |
| 落在配置里 | `encryption.passphrase` | 每日自动备份**无需人工**；重启后照样能传 | 口令与密文同机（虽是不同机器）；能读你用户目录的人/进程就能读到它；别把它同步到云盘 |
| 环境变量 | `encryption.passphraseEnv` | 不落盘，可由系统密钥环/启动脚本注入；非空时**优先**读它 | 需要在 Host 启动前注入；环境变量可能被子进程继承 |

界面与 API 只返回布尔位 `encryption.passphraseSet`，**不回传**口令值（`GET /status`、`GET /config` 中该字段恒为空串）。`PUT /config` 收到空串表示"保持不变"，收到 `null` 或 `'-'` 才清空——这样保存设置不会误删口令。

**口令丢了等于没有云端快照**：加密是自持的，没有找回通道，也没有后门。

## 4. 只监听 127.0.0.1

- 控制 API（[CONTRACT.md](./CONTRACT.md) §5）**只绑定 `127.0.0.1`**，不对外暴露，也不做端口转发建议。
- 需要时设置 `token`：非空则所有请求必须带 `x-recover-token` 头，否则 4xx。
- CORS 为 `*`（契约规定），意味着**任何网页都能向 `127.0.0.1:39070` 发请求**；浏览器侧由此带来的风险靠 `token` 与本机可信前提覆盖。不要在浏览器里长期打开来路不明的页面同时暴露控制端口——这是所有回环控制面插件的共同前提。
- 页面与 API 不读取、不依赖其它插件的内部状态。

## 5. SFTP 凭据：优先密钥

- 首选 `remote.authMode: 'key'` + ed25519：插件可自生成密钥对（`<dataDir>/keys/id_ed25519`，私钥 `0600`），公钥由你贴到服务器 `~/.ssh/authorized_keys`（**服务端** `~/.ssh` = 700、`authorized_keys` = 600）。
- 密码方式（`remote.password`）保留为兼容路径：读回时同样脱敏为 `remote.passwordSet`，但它终究要以明文形态保存在本机 `config.json` 里，且服务器侧必须开 `PasswordAuthentication`，更易被爆破。
- 服务器侧建议：专用账号（而不是 root）、`remote.root` 目录 `700`、账户只允许该用途；有条件的还可限制来源 IP。
- 轮换密钥后**立即**更新服务器上的 `authorized_keys`，旧公钥会立刻失效。

## 6. 凭据卫生

- **不要把你的云厂商 API 密钥粘进任何插件配置**（包括本插件）。本插件只需要 SSH 登录凭据；把 `AK/SK`、对象存储令牌、个人访问令牌塞进 `config.json` 只会扩大泄露面，而且插件根本不会用。
- 同理，不要把口令、密码、私钥内容写进 [Issue](https://github.com/MCviseron/dsh-cloud-recover/issues)、截图或日志粘贴里。
- 日志（`<dataDir>/logs/recover.log`）只保留最近 2000 行，分享前请自行检查。
- `scopes.credentials` 默认开启会把 `.credentials.yaml` 一起备份（内容是密文）。不完全信任服务器时关闭它，恢复后重新登录各服务。

## 7. 参与版本

安全修复只落在当前次版本上（`0.1.x`）。请先升级到最新版再报告问题。

## 8. 报告漏洞

- 一般问题：GitHub Issues —— <https://github.com/MCviseron/dsh-cloud-recover/issues>
- 涉及凭据泄露、认证绕过、路径穿越、密文可解等**敏感**问题：请使用 GitHub 的私密漏洞报告（仓库 **Security → Report a vulnerability**），**不要**开公开 Issue，也不要附带真实密钥/口令/会话内容。
- 报告里请给出：版本（`package.json` 的 `version`）、复现步骤、期望与实际结果、你判断的影响面。我们会在确认修复方案后同步更新 [CHANGELOG.md](./CHANGELOG.md) 的 `Security` 条目。

## 9. 已知边界（诚实清单）

- 本地 blob 明文，依赖本机账户与磁盘加密；
- 清单明文，暴露路径与大小；
- `apply` 恢复会覆盖 `dshHome` 下的同名路径（安全网是 `pre-restore/` 副本，见 [docs/RESTORE.md](./docs/RESTORE.md)）；
- **0.1.0 交付没有执行过任何恢复**，恢复路径的实战验证由使用者完成；
- 口令一旦丢失，云端密文不可恢复。
