# 云端配置（服务器侧）

本文面向**公开使用者**，讲清楚一件事：为了让 `dsh-cloud-recover` 把加密快照送到你自己的服务器，服务器上到底要准备什么、怎么校验。

> 全文不含任何具体账号、地址或密钥；请把 `<尖括号>` 里的内容换成本机的真实值，并且**只写在你自己的机器上**。

## 0. 一句话版本

服务器只要能 **SSH 登录（含 SFTP 子系统）**、并且**有一个可写目录**，就够了。

**不需要**：域名、TLS 证书、Web 服务器、对象存储、云厂商账号、ICP 备案。插件走的是 SSH/SFTP（端口 22 或你自定义的端口），**不是 HTTP 服务**，所以任何"要备案才能用"的流程都跟本插件无关，别为它折腾。

## 1. 前置条件核对

在服务器上确认三件事：

```sh
# 1) sshd 在跑
systemctl status sshd 2>/dev/null || systemctl status ssh 2>/dev/null

# 2) sshd 启用了 SFTP 子系统（插件不用 shell，只用 SFTP）
sshd -T 2>/dev/null | grep -i '^subsystem' || grep -i '^Subsystem' /etc/ssh/sshd_config

# 3) 本机有可写目录（默认就是登录用户的 HOME）
test -w "$HOME" && echo "HOME writable: $HOME"
```

第 2 步应当能看到类似 `subsystem sftp /usr/lib/openssh/sftp-server`（或 `internal-sftp`）的一行。看不到就说明 SFTP 被裁掉了，插件连上也无法传文件——在 `/etc/ssh/sshd_config` 里补上该行后 `sudo systemctl reload sshd`。

## 2. 远端目录布局

插件把内容放在 `remote.root`（配置项，默认 `dsh-backups`）下面，**相对登录用户的 `$HOME`**：

```text
$HOME/<remote.root>/                      # 默认 $HOME/dsh-backups
├── store/<ab>/<sha256>.dcr               # 加密后的内容 blob；ab = sha256 前两位，用于分桶
└── snapshots/<id>.json                   # 快照清单；明文元数据，内容加密
```

- blob 按**内容哈希**命名：同样的内容永远只存一份，所以后续快照基本只增量几十 MB。
- 清单 `<id>.json` 形如 `snap-YYYYMMDD-HHMMSS.json`，只含路径、sha256、字节数、mtime 与加密参数——**不含文件内容**。
- 清理只发生在本插件命名空间内：只会删 `snapshots/*.json` 与不再被任何保留清单引用的 `store/*`。别把别的备份放进这个目录，也别把 `remote.root` 指向系统目录。

建目录（`remote.root` 用默认值时）：

```sh
mkdir -p "$HOME/dsh-backups"
chmod 700 "$HOME/dsh-backups"
```

插件首次上传时会自行创建 `store/` 与 `snapshots/`；手工预建也可以，权限同上（`chmod 700`）。

## 3. 认证方式一：ed25519 公钥（推荐）

插件首次启动时在数据目录生成密钥对：`<dataDir>/keys/id_ed25519` 与 `id_ed25519.pub`（私钥 `0600`，Linux/macOS 之外由 Node 按同样权限落地）。公钥可以直接在侧栏页面的**设置 → 公钥**区域看到（也可调 `GET /keypair` 取 `publicKey` 与 `fingerprint`）。

把它贴到服务器上：

```sh
# 在服务器上执行
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"

# 把插件设置页展示的公钥【整行】粘贴进去（以 ssh-ed25519 开头，末尾是备注）
echo '<粘贴插件展示的那一行公钥>' >> "$HOME/.ssh/authorized_keys"

chmod 600 "$HOME/.ssh/authorized_keys"
```

要点，全部会踩坑：

- **粘贴整行**：`ssh-ed25519 AAAA... <备注>` 三段都要，别只复制中间的 base64。
- **权限必须是 `700` / `600`**：`~/.ssh` = 700，`authorized_keys` = 600。权限过宽时 sshd 会**静默忽略**这个文件（日志里表现为 `Authentication refused: bad ownership or modes`）。
- **HOME 本身不能 group/other 可写**：`chmod g-w,o-w "$HOME"`。
- 认证方式选 `key`（配置项 `remote.authMode: 'key'`）。`remote.keyPath` 留空就用插件自生成的这对密钥；填了路径则用你自己的私钥。
- 想换密钥：设置页「轮换密钥」（`POST /keypair/rotate`）会生成新的密钥对，**旧公钥随即作废**——记得同时更新服务器的 `authorized_keys`，否则下一次备份就因认证失败而中断。

sshd 侧需要允许公钥登录（多数发行版默认如此）：

```text
PubkeyAuthentication yes
```

改完配置执行 `sudo systemctl reload sshd`（Debian/Ubuntu 上是 `ssh`）。

## 4. 认证方式二：密码（兼容路径）

`remote.authMode: 'password'` 时插件用 `remote.password` 登录，走的是 SSH 密码认证，需要服务器允许：

```text
PasswordAuthentication yes
```

这条路保留是为了兼容"手上只有密码"的场景，代价是：密码会以与本机其他配置同样的方式保存（本机 `config.json`，界面与 API 读取时脱敏为 `remote.passwordSet`），且更容易被爆破。**能上密钥就上密钥**；如果一定要用密码，请配 `fail2ban` / 只允许特定来源 IP，并给这个账号最小权限。

## 5. 账号、目录与磁盘水位

**账号**：两种都可。

- **专用账号（推荐）**：新建一个只做备份的账号，HOME 下只放 `dsh-backups`。即使这台机器的凭据泄露，损失也只是快照可达性。
- **root**：默认配置的 `remote.user` 就是 `root`，省事；但 root 的密钥泄露等于整机失守。用 root 时请配合 `authorized_keys` 里的 `from=`/`command=` 限制（若你的 sshd 支持），或者干脆改成专用账号。

**权限**：

| 对象 | 建议权限 | 原因 |
| --- | --- | --- |
| `$HOME/<remote.root>` | `700` | 快照目录只给登录账号自己 |
| `store/`、`snapshots/` | `700` | 由插件创建，权限同上 |
| `~/.ssh` | `700` | sshd 强制要求 |
| `~/.ssh/authorized_keys` | `600` | sshd 强制要求 |

**容量与水位**：核心内容集的一份快照，见 [CONTRACT.md](./CONTRACT.md) §4 的示例清单——约 261 个文件、5.5 亿字节量级；但云端按内容去重，第一次之后通常每次只有增量。规划时按「首次 ≈ 核心内容集大小 × 1.2」估算，并遵循：

- 预留 **≥ 5 GB** 可用空间起步（打开附件/皮肤后要按 GB 级上调）。
- 设**水位告警**：`df -h` 或服务商面板的磁盘告警阈值设 **80%**；磁盘满是恢复失败最常见的原因。
- 需要配额可用 `quota` / 文件系统 `quota` 或容器卷大小限制；插件从「测试连接」读到的 `freeBytes` 就来自该文件系统。
- 保留策略在插件侧（默认云端保留 30 份），服务器不需要自己做轮转。

## 6. 端口与防火墙

- 默认 **22**；改成自定义端口（例如 `Port 2222`）后，配置里 `remote.port` 要跟着改。
- 防火墙放行同一端口：`sudo ufw allow <端口>/tcp` 或 `sudo firewall-cmd --add-port=<端口>/tcp --permanent && sudo firewall-cmd --reload`。
- **云厂商安全组的入方向也要放行同一端口**，这是"本机连不上但 SSH 客户端能连"最常见的分裂原因。
- 插件是**从你的电脑主动出站**连接到服务器，因此**服务器不需要任何出站规则**，也不需要开放 80/443。反过来，本机的出站 22（或自定义端口）必须可用——公司网络里常被拦。
- 建议绑定 SSH 只允许固定来源 IP（`AllowUsers` / 安全组来源），并关闭 `PermitRootLogin` 的密码登录。

## 7. 在插件里校验（这一步别跳）

配置填好后，在设置页点 **「测试连接」**（`POST /remote/test`），返回体：

```json
{ "ok": true, "latencyMs": 42, "remoteRoot": "...", "writable": true, "freeBytes": 12345678901, "sftpVersion": "3" }
```

判定标准：

1. `ok: true` —— 能连上并完成 SFTP 握手；
2. `writable: true` —— 插件在 `remote.root` 里真的写了一个探测文件再删掉，说明**目录存在、账号可写**；
3. `freeBytes` 数量正常 —— 可用空间够放若干份快照；接近 0 就是磁盘/配额满了；
4. `sftpVersion` 有值 —— SFTP 子系统真的启用了。

这四项同时通过才算"云端配好了"。任何一项不对，按下一节排查。

## 8. 排错对照

| 现象 | 多半原因 | 处理 |
| --- | --- | --- |
| 连接超时 | 端口未放行 / 安全组未放行 / 本机出站被拦 | 核对 `remote.port`、防火墙、安全组；`ssh -p <端口> <用户>@<地址>` 手工验证 |
| `Permission denied (publickey)` | 公钥不是整行 / 权限不对 / 账号不匹配 | 重贴整行；`chmod 700 ~/.ssh`、`chmod 600 ~/.ssh/authorized_keys`；核对 `remote.user` |
| `Permission denied (password)` | 服务器禁用了密码认证 | 改用密钥，或临时开 `PasswordAuthentication yes` |
| `writable: false` | `remote.root` 不存在或不可写 | `mkdir -p "$HOME/<remote.root>" && chmod 700 ...`；换专用账号重试 |
| `freeBytes` 极小 | 磁盘/配额将满 | 清理旧快照（插件里删）或扩容；恢复水位告警 |
| `sftpVersion` 为空 | sshd 未启用 SFTP 子系统 | 补 `Subsystem sftp ...` 后 reload |
| 主机密钥相关报错 | 服务器重装过 / 换了机器 | 先用 `ssh` 手工登录核对指纹再重试；校验行为见 `lib/transport.js` |

## 9. 收尾自查清单

- [ ] `sshd` 在运行，SFTP 子系统已启用
- [ ] `remote.root` 目录存在且 `700`，账号可写
- [ ] 认证方式选了 `key`，公钥整行进了 `authorized_keys`，`~/.ssh` = 700、`authorized_keys` = 600
- [ ] 端口在防火墙**与安全组**都放行，本机出站可达
- [ ] 插件里「测试连接」返回 `ok` + `writable: true` + 正常 `freeBytes` + 非空 `sftpVersion`
- [ ] 磁盘水位告警已设（建议 80%）
- [ ] 跑过一次真实上传，云端列表出现条目、`加密` 列显示「是」
- [ ] 对云端快照跑过一次 `dry-run`（下载 + 解密 + 校验，不写任何文件）

下一步：回到 [README.md](../README.md) 的快速开始，或看 [RESTORE.md](./RESTORE.md) 了解恢复。
