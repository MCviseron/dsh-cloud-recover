# 常见问题

## 云端与费用

**一定要云服务器吗？**

不一定。只做本地快照也能用（快速开始第 1 步就是纯本地备份）。但快照的核心价值是异地：硬盘坏了、系统盘重装、笔记本丢了，本地快照会跟着一起没。

**要域名、证书或 ICP 备案吗？**

都不要。插件走 **SSH/SFTP**（默认 22 端口），不是 HTTP 服务，也不对外提供任何网页。任何"要备案才能用"的流程都与此无关。

**必须用云厂商的对象存储吗？**

不需要。任何能 SSH 登录、装有 OpenSSH 的机器都行——VPS、家里的小主机、NAS、甚至一台常开的树莓派。详见 [SERVER-SETUP.md](./SERVER-SETUP.md)。

**要多少磁盘？**

核心内容集的一份快照在 [CONTRACT.md](./CONTRACT.md) §4 的示例里约 261 个文件、5.5 亿字节量级；由于按内容去重，之后每次通常只有增量。起步预留 **≥ 5 GB**，打开附件/皮肤后按 GB 级上调，并把磁盘水位告警设在 80%。

## 备份行为

**什么时候备份？**

默认每天 `22:00`（本机时间，配置项 `backupTime`）。DSH 启动时如果发现今天该跑还没跑，会补跑一次（`catchUp`）。也可以随时点「立即备份」（`kind: manual`）。

**为什么点「立即备份」没反应？**

任务槽只有一个：正在跑备份/恢复时再点会返回 409。看页面上的进度条与阶段文案（`scan → hash → upload → manifest → prune`），或看 `GET /job`。

**备份的时候我正在跑会话，会不会卡住或出问题？**

不会。备份是**只读**的：不拿文件锁、不暂停会话、不向 DSH 发任何指令，代价只是读盘与算哈希占用的磁盘 IO/CPU（首次全量约 542 MB，之后每轮仍要读内容算哈希，但相同哈希不再重复存储与上传）。

- **不会锁文件，也不会暂停会话**：到点（默认 `22:00`）直接开跑，不等会话空闲；同一时刻只有一个任务槽，第二个备份请求返回 409，不会堆叠。
- **不会写出"坏条目"**：每个文件只读一次，写进 blob 的字节就是被算哈希的字节，所以清单里的 `h` 与 blob 内容必然一致。读取期间若发现文件大小变了（会话正在追加），会再读一次取稳定视图，并计入清单的 `totals.volatile`（侧栏该行显示"读时变化 N"）。
- **最坏只丢当轮末尾一点点**：会话日志是追加写的 zstd 流，快照拿到的是读取那一刻的前缀——所以最坏情况是当轮最后一点内容没进这份快照，下一份会补上；**已完成的轮次不受影响**。
- **个别文件读不了也不会毁快照**：被独占锁、或扫描后刚好被删掉的文件会记进清单的 `skipped`（最多 200 条，侧栏显示"跳过 N 个不可读"），其余照常备份，整次作业不会因此失败。

**会备份附件和皮肤吗？**

默认不会。`scopes.attachments`（约 189 MB）、`scopes.skins`（约 314 MB）、`scopes.nodeModules`（约 152 MB）、`scopes.runtimes`（约 89 MB）默认关闭，避免单次快照接近 1 GB。需要就逐项打开。

**为什么 `node_modules` 和 `dsh-runtimes` 默认不备份？**

它们都可以重建：前者 `pnpm install`，后者可重新下载。备份它们只会让快照变大、变慢。

**会话数突然变少是怎么回事？**

两种可能：一是当时的内容集把 `scopes.sessions` 关了；二是 `dshHome` 指错了（`dshHome` 为空时取 `DSH_HOME` 环境变量或 `~/.dsh`）。打开快照清单看 `scopes` 与 `dshHome` 两个字段就能确认。

**它和别的备份工具冲突吗？**

不冲突，但别把本插件的 `remote.root` 和其他工具的目录混在一起——清理只发生在它自己的命名空间里（`snapshots/*.json` 与不再被引用的 `store/*`）。

**两台机器连同一台服务器，保留份数算谁的？**

算**云端的**。服务器上有 `<remote.root>/policy.json`：`{ schema:1, version, cloudRetention, graceMinutes, updatedAt, updatedBy }`——谁改都改同一份，另一台机器下次读到就是你设的值。

但有三件事要说清：

- **首次不自动创建**：没人保存过策略时，各机各按自己配置里的 `cloudRetention` 跑（`GET /policy` 的 `source: 'local'`），插件不会因为"某台机器先跑了一次备份"就替别人定标准；
- **读不到就跳过清理**：服务器连不上或没权限时 `source: 'unreachable'`，这一次的云端清理直接跳过，不会拿默认值去删别人的快照；
- **写入带版本校验**：改的时候带上 `expectedVersion`，版本不符返回 409 `POLICY_CONFLICT`（响应带 `current`），所以两台机器同时改不会静默互相覆盖。

**我把保留份数改小了，会不会马上删掉快照？**

会——下一次云端清理就按新值来。但**宽限期内的新快照受保护**：比 `graceMinutes`（默认 30 分钟，范围 0–1440）更新的快照不会因为超额被删，所以 A 机器刚上传一份、B 机器立刻按旧策略跑清理也删不掉它。清理结果里 `retention` 是本次采用的份数，`protectedByGrace` 是被宽限期保下来的 id。

动手前建议先看一眼 `GET /policy`（或侧栏策略区）：`version` 是不是你刚写的那个、`source` 是 `policy`（云端策略生效）/ `local`（还没人保存过，用的是本机值）/ `unreachable`（这次不会清理）。另外记住 `localRetention` 是本机磁盘的事，仍然各机自己管。

## 数据与位置

**数据目录为什么不在 `~/.dsh` 里？**

因为它要救的正是 `~/.dsh`。放在同一棵树里，误删、误恢复、磁盘损坏会两边一起没。默认位置：`%USERPROFILE%\dsh-cloud-recover`。

**换台机器怎么恢复？**

把整个数据目录拷过去（`config.json` + `keys/` + `local/`），改掉 `remote.*`，或在 CLI 里用 `list` / `materialize` / `restore` 直接操作。云端快照需要能连上原服务器。注意：**口令丢了就解不开云端内容**。

**卸载会删快照吗？**

不会。卸载只影响 profile 的依赖与 roster，`<dataDir>` 与服务器上的 `remote.root` 都还在，需要手动清理。

**删掉的快照还能找回吗？**

不能。删除是删清单文件，以及（清理时）不再被任何保留清单引用的 blob。删之前想清楚。

## 灾备与异常守护

**如果 dsh 又被重置、插件也被卸了，怎么恢复？**

按"还剩什么"分三种情形：

1. **只有 `~/.dsh` 被清，数据目录还在**：重装插件（在 profile 里 `pnpm add dsh-cloud-recover@link:<本仓库路径>`）、刷新 GUI，侧栏「云端备份」里直接就能看到本地快照——**远端与口令都不用重填**。挑一份 `dry-run` 通过后 `apply`，再重启 DSH。
2. **数据目录也没了、或换了台机器**：重装插件后重新填远端 `host` / 账号 / 认证方式 / 口令（加密口令同样要填），再打开本地/云端列表——云端条目要能连上服务器才会出现；然后 `dry-run` → `apply` → 重启 DSH。
3. **DSH 起不来、GUI 打不开**：走 CLI，不依赖 Host 进程：

   ```sh
   node scripts/dcr.mjs list
   node scripts/dcr.mjs restore --apply --yes
   ```

   数据目录不在默认位置时加 `--data-dir <路径>`（例如 `--data-dir E:/dsh-cloud-recover`）；恢复完成后再启动 DSH。

> **恢复口令必须另存。** 云端 blob 是自持加密（AES-256-GCM + `scrypt`），**口令丢了 = 云端密文永久不可解**——没有找回通道、也没有后门。请把口令留在一个和本机分开的地方（密码管理器、纸质记录等）。

**异常守护会替我自动恢复吗？**

不会，它**只告警**。开启 `emergencyGuard` 后，命中条件（会话数从 ≥5 掉到 0、插件数从 ≥3 掉到 0、或 `profiles/<profile>/package.json` 消失）时侧栏会提示，30 分钟内只报一次，数据经 `GET /status` 的 `guard` 字段下发。它**不写 `~/.dsh`、不自动恢复、不自动删除任何文件或快照**——恢复永远只能由你显式发起（`apply` 还要输入 `RESTORE`）。

**想把快照库挪到另一块盘？**

用 `POST /datadir { path }`：数据目录（`local/`、`keys/`、`logs/`、`state.json`）整体复制过去，`config.json` 留在 `%USERPROFILE%\dsh-cloud-recover` 不动；旧目录不删，**重启 Host 后生效**。目标放进 `~/.dsh` 之内、或目标已有同名条目都会被拒绝。理由见 [CONTRACT.md](./CONTRACT.md) §3：整盘或整用户目录级删除时，同盘的备份会一起没。

**完整校验之后下载的文件去哪了？会一直占磁盘吗？**

它们会留在本地内容寻址库（`local/store/`）里，供后续恢复直接复用——所以同一份快照先 `dry-run` 再 `apply` 时，恢复阶段**不会重新下载**。

也不会一直占着：凡是**没有任何本地快照引用**的临时 blob，闲置超过 `blobCacheTtlHours`（单位是**小时**，默认 1，可配 1–720）后会被自动清理。插件启动时会立即补扫一次（覆盖"DSH 没开、期间已过期"的情况），之后每 5 分钟试一次。

TTL 从**最后一次使用**开始算，不是从下载完成起算：校验或恢复时从本地库读到某个 blob，会把它的 mtime 刷新到当前，所以"上午校验完、下午才恢复"不会被当成过期删掉。清理另有两类保护——**有任务在运行**、或本地库存在 `.download-*.part`（有下载正在进行）时，整轮跳过。

清理只碰 `local/store/` 下无引用的过期 blob，**`local/snapshots/`、`pre-restore` 快照与云端归档永不因此被删**。想少占空间就把 TTL 调小，想留着给多次恢复复用就调大。

顺带回答一个常见担心：即使跳过 `dry-run` 直接 `apply`，恢复的第一段也会先自动预下载并校验全部 blob（不写 `~/.dsh`），所以不存在"没校验就恢复"。

**下载一个大文件、传得比 TTL 还久，会不会被当成过期弄坏？**

不会。四个原因叠加：

- 传输中的数据在 `.download-<sha>.part`，任何列举都跳过 `.part`，清理也看不到它；
- blob 文件只在**下载完成 + 解密 + SHA-256 校验通过**之后才出现在库里；
- mtime 是写入时刻，传多久都不会显旧；
- 只要有任务在运行、或库里存在 `.download-*.part`，清理整轮跳过。

真正的硬限制是**单次传输超时 30 分钟**：单个 blob 传超时会被中断并重试，而不是留下半截文件。

**老配置要手动改吗？**

不用。旧键 `blobCacheTtlMinutes` 会自动按 `ceil(分钟 / 60)`、最小 1 小时迁移成 `blobCacheTtlHours`，随后旧键被删除。

## 加密与安全

**本地也是加密的吗？**

不是。本地 blob 是明文，云端才是密文（默认 `encryption.enabled: true`）。这是刻意的：本地要能随时 dry-run 与 materialize，加密只负责"离开本机之后"。

**口令存哪里？**

存在本机 `<dataDir>/config.json`（权限 0600），界面上脱敏为布尔位 `encryption.passphraseSet`。不想落盘就设 `encryption.passphraseEnv`，让它从环境变量读。取舍见 [SECURITY.md](../SECURITY.md)。

**服务器管理员能看到我的会话内容吗？**

看不到内容，但**看得到清单**：快照清单是明文，包含文件相对路径、sha256、大小、mtime 与加密参数。这就是"不解密也能列出云端条目"的代价。

**`scopes.credentials` 要不要关？**

如果你不完全信任那台服务器（多人共用、租来的 VPS），建议关掉：`.credentials.yaml` 会被加密上传，但仍存在合规与外泄风险。关掉后恢复时需重新登录各家服务。

**控制 API 会暴露到局域网吗？**

不会。只监听 `127.0.0.1`，并且当 `token` 非空时还要求 `x-recover-token` 头。

## 故障排查

**连不上服务器怎么办？**

按顺序：手工 `ssh -p <端口> <用户>@<地址>` 是否成功 → 安全组与防火墙是否放行该端口 → 本机能否出站 → 插件「测试连接」返回什么。完整对照表见 [SERVER-SETUP.md](./SERVER-SETUP.md) §8。

**「测试连接」显示 `writable: false`？**

`remote.root` 目录不存在或该账号不可写。在服务器上 `mkdir -p "$HOME/<remote.root>" && chmod 700 "$HOME/<remote.root>"` 后重试。

**端口 39070 被占了？**

改配置项 `port`（页面设置或 `config.json`）并重启 Host。端口只用于本机回环，换一个不影响任何云端设置。

**GUI 侧栏看不到「云端备份」？**

依次检查：装在了错误的 profile、依赖名不是裸包名 `dsh-cloud-recover`、宿主缺少 `@deepseek-ai/dsh-client-ui-slots`、GUI 没重载。详见 [CLIENT-SETUP.md](./CLIENT-SETUP.md) §4。

**恢复后数据没变化？**

必须先完全退出 DSH 再启动（不是只刷新 GUI），否则内存里的旧状态会把恢复结果覆盖回去。见 [RESTORE.md](./RESTORE.md) §6。

**恢复时报警"解密失败：口令错误或文件损坏"怎么办？**

先分清两种情形，处理方式完全不同。

**① 口令真的不对**：**全部** blob 都失败，换一次口令还是同样的报错。处理：核对 `encryption.passphrase`（或 `encryption.passphraseEnv` 指向的那个环境变量）是否就是当初加密用的口令；口令确实丢了，云端密文就解不开，只能退回本地快照。

**② 历史 salt 混用**：一部分成功、一部分失败。这是 0.1.7 及之前的缺陷——每份快照各自生成一个 KDF salt，而 blob 是按内容哈希**共享**的；后一份快照引用前一份已上传的 blob 时，清单只记自己的 salt，那些旧 blob 就解不开了（典型特征：失败数量恰好等于"上次已存在、被跳过上传"的数量）。0.1.8 起会自动回退：先试清单自己的 salt，再依次试所有已知 salt（配置里的 `encryption.knownSalts` 加上本地与云端清单里出现过的 salt）；用到历史 salt 的 blob 会计入恢复结果的 `legacyBlobs`，日志里也会注明。

**升级到 0.1.8 之后不需要重新上传**：直接重新执行恢复（`dry-run` 或 `apply`）即可。前提是对应的老清单还在、或它的 salt 已经记进 `knownSalts`——两样都丢了才真的解不开，这也是 0.1.8 会把见过的 salt 持久化下来的原因。

**DSH 开着也能恢复吗？**

能，而且不需要你先退出。0.1.14 起 `apply` 不再因为"有会话在写"就拒绝：它会把最近 `restoreActiveWindowMinutes`（默认 10）分钟内被写过的会话数放进结果的 `liveSessions` 里（0 表示没有），**只作提示**。

要留意的是**恢复之后**：运行中的 DSH 不会锁这些文件，但它会对**当前正打开着的会话**继续按**旧的文件偏移**追加写——如果这个文件刚被回填成另一份内容，尾部就会被写乱。所以正确做法是**apply 成功后立刻重启 DSH**（见下一问），别隔很久再重启。

（旧版本里那个"409 需要 `acknowledgeActiveSessions` 确认"的拦截已经移除；该字段还在，但不再起作用。）

**恢复后怎么重启 DSH？**

三种方式任选其一：

- **点按钮**：恢复区的「立即重启 DSH」，等价于 `POST /system/restart { "delaySeconds": 2 }`；
- **打接口**：直接向回环控制 API 发同一个请求；
- **手动**：完全退出 DSH 再启动（不是只刷新 GUI，`dsh web` 也要停掉再起）。

插件重启的做法：写 `<dataDir>/restart-dsh.ps1`，用 `cmd /c start /b powershell …` 放出去（**不 detached**：Windows 上 `detached: true` 会走 DETACHED_PROCESS，powershell 5.1 在那状态下直接 exit 0、根本不执行脚本），以隐藏窗口运行；脚本先按 exe 路径结束相关进程、等它退出（上限 40 秒），清掉 `ELECTRON_RUN_AS_NODE`，再用 `Start-Process` 把 GUI 拉起来；日志写在 `<dataDir>/logs/restart.log`，第一行是 `restart helper start`，插件靠它确认助手真的跑起来了，校验不到就报错。接口返回 `{ ok, scriptPath, logPath, exePath, source, delaySeconds }`。

按钮置灰或返回 409 `RESTART_TARGET_UNKNOWN`，说明推断不出 DSH 的可执行文件：在设置里填 `restartExePath`（或 `config.json` 同名键）。`GET /status` 的 `restart` 会显示它当前认到的 `exePath` 与 `source`（`config.restartExePath` / `process.execPath` / `argv[0]` / `argv[2]` / `known-install-path` / `unresolved`）。

**恢复到更早的快照后，为什么工作区没了、会话还在"未分组"？**

因为恢复是**覆盖式**的，不是"把磁盘还原成快照那一刻"：

- `apply` 只写清单里出现过的路径，**不删**磁盘上多出来的文件；
- 侧栏的分组由 `storages/workspace.json` 驱动。恢复到更早的快照时它被回滚成旧版，快照之后新建的会话目录就不在它的索引里；
- 结果就是会话文件还在，界面上却被折叠进"未分组"，看起来像"工作区没了"。

0.1.15 起有开关 `restorePruneExtraneous`（默认开）：apply 写完后把这些"磁盘上有、清单里没有"的文件**移入**回收目录，恢复更接近快照状态；把它设为 false 就回到纯覆盖行为。

**回收目录在哪、怎么找回？**

位置：`<dataDir>/restore-trash/<快照 id>/`，按原来的相对路径保留层级。恢复结果里的 `extraneousMoved` 是搬了多少个文件，`extraneousTrash` 是这次用的目录。

找回：把需要的文件从那里**复制回** `~/.dsh` 的对应相对路径，再重启 DSH 即可。不需要了就把整个 `<快照 id>` 目录删掉——插件不会自动清理它。

它不会误伤大目录：枚举用的是与快照**完全相同**的 scope 规则，`node_modules` / `attachments` / `runtimes` 之类永远不会被搬；如果快照清单为空，这一步直接跳过，不会把磁盘清空。

**恢复后 DSH 会自动重启吗？不想重启怎么办？**

默认会：`autoRestartAfterRestore`（默认开）在 apply 成功后安排 3 秒后重启，走与 `POST /system/restart` 相同的机制（`cmd /c start /b powershell …`，**不 detached**、不弹控制台窗口，并校验助手确实写了 `restart helper start` 日志）。

- 成功时结果里有 `autoRestart`；失败则给 `autoRestartError`，这时手动点恢复区的「立即重启 DSH」。
- 不想被打断：把 `autoRestartAfterRestore` 设为 false，自己择时重启——但别拖太久，DSH 会对当前打开的会话按旧偏移继续追加写，拖久了可能把刚回填的文件尾部写乱。
- 安全快照也可以关：`preRestoreSnapshot: false` 时 apply 不再落 `pre-restore` 快照，结果里该字段为 `null`（省掉一次全量扫描 + 落盘，但就没有"退回上一次"的安全网了）。


**提示磁盘空间不足怎么办？**

那是 `apply` 的**磁盘预检**：插件按清单算了"还没下载到本地的 blob"总字节，与数据目录所在卷的可用空间比较，留 64 MB 余量后仍然不够，于是返回 **507**（`ENOSPC_PREFLIGHT`），报错里写「还需要下载 X MB / 只剩 Y MB」。

三条路：

- **清理那个卷**：删旧快照、清回收站和临时文件，腾出至少那么多空间；
- **只做本地回填**：改用 `where: "local"`——不需要再下载，只需要放得下要写入的内容；
- **换卷**：`POST /datadir { path }` 把数据目录迁到更大的盘（旧目录保留，重启后生效），再重新 apply。

它只是拒绝在放不下的时候动手，不会删你任何文件。

**日志在哪？**

`<dataDir>/logs/recover.log`（滚动保留最近 2000 行），或页面「日志」分段（`GET /logs?lines=120`）。

## 其它

**这个插件会改我的 `~/.dsh` 吗？**

备份路径只读；只有 `apply` 恢复会写 `dshHome`，而且**只写清单里列出的路径**——快照里没有的额外文件不会被删除，`dshHome` 之外的路径一律拒绝。写之前它还会先落一份 kind 为 `pre-restore` 的本地快照（内容寻址去重，通常几乎不占额外空间），id 记在恢复结果的 `preRestoreSnapshot` 字段里；要回退就对那份快照再走一遍恢复/导出（`dsh-cloud-recover list` 能看到它，用它的 id）。

**支持 Windows 之外的系统吗？**

Node 层面是跨平台的（`^22.19.0 || >=24`），路径默认值面向 Windows；非 Windows 请显式设置 `dataDir`（以及需要时的 `dshHome`）。

**发现安全问题怎么报？**

见 [SECURITY.md](../SECURITY.md)，**不要在公开 Issue 里粘贴任何真实凭据**。
