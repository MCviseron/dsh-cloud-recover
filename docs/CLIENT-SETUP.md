# 客户端配置（本机侧）

本文讲清楚：在一台已经装好 DeepSeek Harness（DSH）的机器上，怎么把这个插件装进某个 profile、装完怎么配、配置项各是什么、数据落在哪里。

> 文中 `<尖括号>` 表示需要你替换的占位值。本文不包含任何真实账号、地址或凭据。

## 1. 前置条件

| 项 | 要求 |
| --- | --- |
| DeepSeek Harness | 含 Web GUI（侧栏页面靠 `@deepseek-ai/dsh-client-ui-slots`） |
| Node.js | `^22.19.0 || >=24` |
| pnpm | `10.x` |
| 运行时依赖 | `ssh2`（随包安装，无需手工装） |
| 云端 | 可选；见 [SERVER-SETUP.md](./SERVER-SETUP.md) |

## 2. 用 `link:` 安装到 profile

DSH 的插件是按 **profile** 装载的，所以要在你要用的那个 profile 目录里装（下面以 `desktop` 为例）。

```sh
# 1) 进入 profile 目录
cd "$USERPROFILE/.dsh/profiles/desktop"
# PowerShell: cd "$env:USERPROFILE\.dsh\profiles\desktop"

# 2) 以 link 方式安装本仓库（路径换成你机器上的实际位置）
pnpm add dsh-cloud-recover@link:D:/Program/DSH-Plugin-Class/dsh-cloud-recover
```

安装完 `profiles/desktop/package.json` 的 `dependencies` 里会出现一行：

```json
{
  "dependencies": {
    "dsh-cloud-recover": "link:D:/Program/DSH-Plugin-Class/dsh-cloud-recover"
  }
}
```

**依赖名必须是裸包名 `dsh-cloud-recover`**，与仓库 `package.json` 的 `name` 完全一致：

- 不要写成 `@scope/dsh-cloud-recover`；
- 不要起别名（`cloud-recover: link:...`）；
- 不要写成 `dsh-cloud-recover@0.1.0` 这类版本号依赖（本地源码用 `link:`）。

原因很实际：DSH 从依赖名去找包的 `package.json`，再按其中的 `dsh.bundle.patch`（本包指向 `./cordis.patch.yml`）与 `dsh.client.inject` 装载。名字不对，包在磁盘上但不会被挂进 roster，侧栏自然什么都不会出现。

> 已装过旧版本时，`pnpm add` 会就地更新 `link:` 指向；不需要先 `remove`。

## 3. roster 行：`cordis.patch.yml`

仓库自带 `cordis.patch.yml`，并且在 `package.json` 里用 `dsh.bundle.patch` 声明；DSH 装载插件时会自动应用。插入的这一行是：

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

如果你手工维护 profile 的 `cordis.patch.yml`（例如多插件合并成一份），把上面的 `insert` 块原样加进去：

- `id` 必须是插件 id **`cloud-recover`**（不是包名）；
- `name` 必须是包名 **`dsh-cloud-recover`**；
- `config` 里的键只提供**初值**，之后以 `<dataDir>/config.json` 为准。

## 4. 刷新 GUI

```sh
# 重载 Web GUI：Ctrl+R，或重启
dsh web
```

刷新后侧栏出现「云端备份」图标，点开是一个页面，分「概览 / 手动备份 / 快照（本地 + 云端）/ 设置 / 恢复 / 日志」分段。看不到图标时按顺序查：profile 名对不上、依赖名不是裸名、宿主的 `slots` 服务未提供（`@deepseek-ai/dsh-client-ui-slots`）、GUI 缓存未刷新。

## 5. 数据目录

| 项 | 默认值 | 说明 |
| --- | --- | --- |
| `dataDir` | `%USERPROFILE%\dsh-cloud-recover` | **刻意不在 `~/.dsh` 内**；`local/`、`keys/`、`logs/`、`state.json` 可经 `POST /datadir` 迁到别的盘，`config.json` 固定在配置根 |
| `dshHome` | `process.env.DSH_HOME ?? ~/.dsh` | 被备份的源目录 |

为什么不在 `~/.dsh` 里：快照的意义是"数据没了还能捞回来"。如果快照和它要救的数据放在同一棵树里，误删 `~/.dsh`、磁盘写坏、或误恢复一次，两边会一起没。

目录分两块：**配置根固定，数据目录可迁移**。

```text
%USERPROFILE%\dsh-cloud-recover\        # 配置根（固定）
└── config.json                          # 全部配置（含口令字段，权限 0600）

<dataDir>\                              # 数据目录（默认同上，可迁到别的盘）
├── keys/
│   ├── id_ed25519                       # 私钥（0600，首次启动生成）
│   └── id_ed25519.pub                   # 公钥（贴到服务器）
├── local/
│   ├── store/<ab>/<sha256>              # 明文 blob（内容寻址去重）
│   └── snapshots/<id>.json              # 清单（含 apply 前自动落下的 kind: pre-restore 快照）
├── logs/recover.log                     # 滚动日志（最近 2000 行）
└── state.json                           # 运行状态与守护节流
```

**迁移数据目录**（`POST /datadir`）：

```json
POST /datadir  { "path": "E:/dsh-cloud-recover" }
→ { "ok": true, "from": "…", "to": "E:/dsh-cloud-recover", "copied": 261, "bytes": 123456789, "oldKept": true, "restartRequired": true }
```

- 迁移的是数据目录（`local/`、`keys/`、`logs/`、`state.json`），`config.json` 留在配置根不动；
- **旧目录不删**（`oldKept`），确认新目录可用后自己清理；
- **重启 Host 后生效**（`restartRequired`）；
- 目标放进 `~/.dsh` 之内、或目标处已有同名条目都会被拒绝，不会覆盖。

**为什么建议换到另一块盘**：整盘故障、重装系统、或整用户目录被清空时，同盘的"备份"会跟着一起没。数据目录挪到另一块物理盘（或另一台机器）才算真正多一份；见 [CONTRACT.md](./CONTRACT.md) §3。

## 6. 首次生成密钥

首次启动（或首次打开设置页）时会生成 ed25519 密钥对：

- 私钥 `<dataDir>/keys/id_ed25519`，权限 `0600`；
- 公钥 `<dataDir>/keys/id_ed25519.pub`；
- 设置页「公钥」区域展示公钥与指纹（`GET /keypair` 也返回 `publicKey` / `fingerprint`）。

把公钥**整行**贴到服务器 `~/.ssh/authorized_keys`（`~/.ssh` = 700、`authorized_keys` = 600），步骤见 [SERVER-SETUP.md](./SERVER-SETUP.md) §3。

「轮换密钥」会作废旧密钥对——轮换后必须同步更新服务器上的 `authorized_keys`，否则下一次上传认证失败。

## 7. 设置项逐条

所有条目都可在侧栏页面的**设置**分段里改，保存即写回 `<dataDir>/config.json`。默认值与 [CONTRACT.md](./CONTRACT.md) §2 一致（`lib/config.js` 为唯一权威）。

### 常规

| 设置项 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 启用插件 | `enabled` | `true` | 关掉后不扫描、不备份、页面只读 |
| 控制 API 端口 | `port` | `39070` | 只监听 `127.0.0.1`；改完要重启 Host |
| 访问令牌 | `token` | 空 | 非空时所有请求需带 `x-recover-token` 头 |
| 每日自动备份 | `scheduleEnabled` | `true` | 定时开关 |
| 备份时间 | `backupTime` | `'22:00'` | 本机时间 `HH:MM` |
| 错过补跑 | `catchUp` | `true` | 启动时若今天该跑还没跑，补一次 |
| 上传云端 | `uploadEnabled` | `true` | 生成快照后是否 SFTP 上传 |
| 异常守护 | `emergencyGuard` | `false` | 只在会话数/插件数归零或 profile 的 `package.json` 消失时告警（30 分钟内一次）；不写 `~/.dsh`、不自动恢复、不自动删除 |
| 本地保留条数 | `localRetention` | `14` | 超出后按最旧清理 |
| 云端保留条数 | `cloudRetention` | `30` | 只清理本插件命名空间 |

### 内容集（`scopes`）

| 设置项 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 会话 | `scopes.sessions` | `true` | `~/.dsh/sessions`（会话全文，最该备的） |
| 状态存储 | `scopes.storages` | `true` | `~/.dsh/storages`（workspace / schedule / 缓存） |
| profile 配置 | `scopes.profilesConfig` | `true` | `package.json`、`cordis.patch.yml`、`pnpm-lock.yaml` |
| 根级小文件 | `scopes.rootFiles` | `true` | `*.json`、`.anonymous-user-id`、`.dshw-*` |
| 凭据文件 | `scopes.credentials` | `true` | `.credentials.yaml`；不建议在不受信任的服务器上开 |
| 插件数据 | `scopes.pluginData` | `true` | `*-plugin`、`task-board`、`.agent-presets`、`dsh-usage`、`llm-deepseek` |
| 附件 | `scopes.attachments` | `false` | 约 189 MB |
| 皮肤 | `scopes.skins` | `false` | 约 314 MB |
| 依赖目录 | `scopes.nodeModules` | `false` | 约 152 MB，可 `pnpm` 重装 |
| 运行时 | `scopes.runtimes` | `false` | 约 89 MB，可重下 |

后四项默认关，是为了把单次快照从"近 1 GB"压到"几百 MB 以内"；打开前先确认云端可用空间。

### 远端（`remote`）

| 设置项 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 主机 | `remote.host` | 空 | 服务器地址（IP 或域名） |
| 端口 | `remote.port` | `22` | SSH/SFTP 端口 |
| 账号 | `remote.user` | `'root'` | 登录账号；建议专用账号 |
| 认证方式 | `remote.authMode` | `'key'` | `'key'` 或 `'password'` |
| 私钥路径 | `remote.keyPath` | 空 | 空 = 用插件自生成密钥 |
| 登录密码 | `remote.password` | 空 | 仅 `authMode === 'password'`；读回时脱敏为空，只给 `remote.passwordSet` |
| 远端目录 | `remote.root` | `'dsh-backups'` | 相对远端 `$HOME` |

### 加密与路径（`encryption` / 顶层）

| 设置项 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 云端加密 | `encryption.enabled` | `true` | 只影响云端 blob；本地副本始终明文 |
| 口令 | `encryption.passphrase` | 空 | 存在本机 `config.json`（`0600`）；读回脱敏为 `encryption.passphraseSet` |
| 口令环境变量 | `encryption.passphraseEnv` | 空 | 非空则优先读该环境变量，适合不想落盘的场景 |
| 配置版本 | `version` | `1` | 迁移用 |
| DSH 目录 | `dshHome` | 空 | 空 = `DSH_HOME` 环境变量或 `~/.dsh` |
| 数据目录 | `dataDir` | 空 | 空 = `%USERPROFILE%\dsh-cloud-recover`；可用 `POST /datadir` 迁移（旧目录保留、重启生效） |
| Profile | `profile` | 空 | 空 = `'desktop'` |

> 口令**忘了就解不开**已经上传的快照——确认口令后再改，别在已有云端快照的情况下随手改掉。

## 8. 保存后校验

1. **测试连接**：设置页按钮（`POST /remote/test`），要看到 `ok: true`、`writable: true`、正常的 `freeBytes`、非空 `sftpVersion`。
2. **手动备份一次**：「立即备份」（`POST /backup`，`kind: 'manual'`），进度条按 1 秒轮询 `GET /job`；完成阶段依次走 `scan → hash → upload → manifest → prune`。
3. **看两张表**：本地与云端条目应当 `id` 相同、`files` 与 `bytes` 一致；云端条目 `加密` 列为「是」。
4. **跑一次 dry-run**：恢复区对云端快照点 `dry-run`，它会下载 + 解密 + 校验全部 blob，但**不写任何文件**。详见 [RESTORE.md](./RESTORE.md)。

## 9. 卸载与清理

```sh
cd "$USERPROFILE/.dsh/profiles/desktop"
pnpm remove dsh-cloud-recover
```

刷新 GUI 即生效。**卸载不删数据**：

- 本地快照与密钥在 `<dataDir>`，需要时手动删；
- 云端快照在服务器的 `<remote.root>`，需要在插件里删（走保留/清理逻辑）或登录服务器手动删。

## 10. 与云端对不上时先看这两处

- 本机日志：`<dataDir>/logs/recover.log`，或页面「日志」分段（`GET /logs?lines=120`）。
- 服务器侧：目录权限与磁盘剩余（`ls -ld`、`df -h`），对照 [SERVER-SETUP.md](./SERVER-SETUP.md) §8。

## Windows 上的 `link:` 依赖修复

pnpm 有时会把 `"dsh-xxx": "link:D:/Program/..."` 重建成目标被错误解析成
`<profile>/D:/Program/...` 的符号链接，结果是**插件全部消失但 `package.json` 看起来没变**。
判断方法：

```bash
cd ~/.dsh/profiles/desktop
node -e "const fs=require('fs');for(const n of fs.readdirSync('node_modules').filter(x=>x.startsWith('dsh-')))console.log(fs.existsSync('node_modules/'+n), n)"
```

输出里出现 `false` 就是中招了。修复（把坏链接重建成指向真实目录的 junction）：

```bash
node scripts/repair-links.mjs --dry-run   # 先看会修哪些
node scripts/repair-links.mjs             # 实际修复
```

修复后可再跑一次上面的一行检查确认全部为 `true`，然后重启 DSH。
