# 恢复手册

> **本次交付没有执行过任何恢复。** 0.1.0 的插件里所有恢复路径都已实现并可调用（页面按钮、dry-run、CLI），但交付过程中**没有对任何真实数据跑过 `apply`**。第一次在真实环境里跑 apply 的，是你；请先在不重要的机器上练一遍。

## 1. 恢复链路长什么样

恢复不是"下载一个压缩包解压"，而是两段拼起来：

```text
最近快照清单 (snapshots/<id>.json)
      │  每个文件：相对 dshHome 的路径 p + 内容 sha256 h + 字节数 s + mtime m
      ▼
增量 blob 仓库 (store/<ab>/<sha256>[.dcr])
      │  按 h 取出内容；缺任何一个 blob，对应文件就拼不出来
      ▼
按 p 写回 <dshHome> 下的原位置（并校验 h）
```

两个直接推论：

- **blob 仓库是跨快照共享的**，一次快照只包含"相对上次新增"的内容，所以恢复某一版必须能访问到它引用到的所有 blob——**别手工删 `store/` 里的文件**。
- **清单是明文**（只含路径与哈希），所以不解密也能知道某份快照里有哪些文件；内容在 blob 里，是密文。

## 2. 两条恢复路径

| 场景 | 路径 | 入口 |
| --- | --- | --- |
| DSH 正常启动、GUI 可用 | 插件侧一键恢复 | 侧栏「云端备份」→ 恢复区（`POST /restore`） |
| DSH 起不来 / GUI 打不开 / 想在裸机上恢复 | CLI | `scripts/dcr.mjs`（`list` / `materialize` / `restore`） |

两条路径用的是同一套清单与 blob 逻辑，结果一致；CLI 不需要 Host 进程，因此**恰恰适合 DSH 已经坏掉的场面**。

## 3. 路径 A：插件侧一键恢复

### 3.1 先 dry-run（必做）

恢复区选中一条快照 → 点 `dry-run`：

```json
POST /restore  { "id": "snap-YYYYMMDD-HHMMSS", "where": "cloud", "mode": "dry-run" }
```

- `where`：`"local"` 用本地 blob，`"cloud"` 先从服务器下载缺失的 blob；
- `mode: "dry-run"` **只下载、解密、校验哈希，不往 `dshHome` 写任何文件**；
- 返回 `{ ok, jobId }`，任务阶段依次为 `download → verify → extract`（只走到校验，不落盘覆盖）。

dry-run 全绿，才继续下一步。它验证的正是"口令对不对、blob 全不全、哈希有没有坏"。

### 3.2 再 apply：三段式 + 磁盘预检 + 恢复后重启

```json
POST /restore  { "id": "snap-...", "where": "cloud", "mode": "apply", "confirm": "RESTORE" }
```

`apply` **必须**带上 `confirm: "RESTORE"`（否则 400）；页面上还要勾选确认框并手动输入 `RESTORE`，点击前会再弹一次二次确认文案；加密快照如果没配 `encryption.passphrase` / `encryption.passphraseEnv`，请求里也可以带 `passphrase`。

它不是"边下载边覆盖"，而是四段：

| 段 | 做什么 | 会不会写 `dshHome` |
| --- | --- | --- |
| ① 预下载并校验 | 把清单引用的 blob 全部下齐（云端缺的补齐），逐个解密并比对 sha256 | **不写**，一个字节都不动 |
| ② 落 `pre-restore` 快照 | 对将被覆盖的路径做一份普通本地快照（见 §4） | 只读源文件 + 写本地快照库 |
| ③ 纯本地回填 | 只用本地 blob 把内容写回 `dshHome` 的对应位置 | 只在这一段写 |
| ④ 移出孤儿文件 | 把"磁盘上有、清单里没有"的文件**移入** `<dataDir>/restore-trash/<快照 id>/`（按相对路径保留层级，**不是删除**）；枚举用与快照完全相同的 scope 规则，`node_modules` / `attachments` / `runtimes` 之类永不触碰；清单为空时直接跳过。可用 `restorePruneExtraneous` 关掉 | 只搬文件，不删 |

①②③任一段失败（口令错、缺 blob、哈希不符、断线、磁盘写满）都会报错停下，`dshHome` 保持原样，最坏情况仍可用 §4 的 `pre-restore` 快照退回。所以"恢复失败反而把数据搞坏了"这种情形，在设计上不会发生。

其中 ② 可以用 `preRestoreSnapshot: false` 关掉（默认开）：省掉那一次全量扫描与落盘，代价是不再有安全网，结果里的 `preRestoreSnapshot` 会变成 `null`。

#### 活跃会话不再拦截（但恢复后必须重启）

0.1.14 起 `apply` **不会**因为"你正在用 DSH"被拒绝：它仍会统计最近 `restoreActiveWindowMinutes`（默认 10）分钟内被写过的会话文件，把数量放进结果的 `liveSessions` 里（0 表示没有），**仅作提示**——不返回 409，也不需要你再确认什么（请求体里的 `acknowledgeActiveSessions` 字段已无作用，只是保留兼容）。

为什么可以这么做，以及真正的风险在哪：

- 运行中的 DSH **不会锁**这些会话文件，回填是能写进去的；
- 危险的是 DSH 会对**当前正打开着的会话**继续按**旧的文件偏移**追加写——如果这个文件刚被回填成另一份内容，后续追加就会写乱它的尾部。

所以结论不是"先退出 DSH"，而是：**恢复成功后立即重启 DSH**（页面上的「立即重启 DSH」按钮，或 `POST /system/restart`，见 §6）。重启越早，尾巴被写乱的机会越小。

#### 磁盘空间不够会被拒绝：507 `ENOSPC_PREFLIGHT`

插件按清单算出**尚未在本地**的 blob 总字节，与数据目录所在卷的可用空间比较，并留 64 MB 余量；不够就返回 507，报错里写明「还需要下载 X MB / 只剩 Y MB」。

两种处理办法：

- **腾空间**：清理数据目录所在卷上的无用文件（旧快照、回收站、临时文件），或改用 `where: "local"` 只做本地回填（不需要再下载）；
- **换卷**：用 `POST /datadir` 把数据目录迁到空间更大的盘（旧目录保留、重启后生效），再重新 apply。

> 在 `mode: "apply"` 里只剩**磁盘预检**这一道硬闸门；活跃会话只统计成 `liveSessions` 提示，不再拦你。预检不改变快照内容，也不删除任何文件——只是拒绝在"放不下"的时候动手。

#### 为什么恢复后会话还在、还变成"未分组"？

这是**覆盖式恢复**的正常表现，不是数据损坏。

- `apply` 只写清单里出现过的路径，**不删**磁盘上多出来的文件；
- 侧栏的分组由 `storages/workspace.json` 驱动；恢复到更早的快照时它被回滚成旧版，快照之后新建的会话目录就不在它的索引里；
- 于是会话文件还在磁盘上，界面里却被折叠进"未分组"。

0.1.15 起 `restorePruneExtraneous`（默认开）会在第 ④ 段把这些"磁盘有、清单没有"的文件移进回收目录，恢复更接近"回到快照那一刻"；想保留纯覆盖行为就把它关掉。回收目录在哪、怎么找回，见 [FAQ.md](./FAQ.md)。

### 3.3 只想拿到文件？

如果你要的是"把某份快照解成可翻看的目录"，而不是覆盖回去，用 **materialize**：

```json
POST /materialize  { "id": "snap-...", "outPath": "<可选：输出目录>" }
→ { "ok": true, "path": "<生成的 tar.gz 路径>", "bytes": 12345678 }
```

它把快照引用的本地 blob 重组为一个**明文 tar.gz**，不碰 `dshHome`。注意：生成的包是明文，用完记得删。

## 4. apply 之前一定先落一份 pre-restore 快照

这是硬约束：任何 `apply` 在写文件之前，先对**将被覆盖的那些路径**做一份**普通的本地快照**——kind 记为 `pre-restore`，走的是和日常备份完全相同的存储路径（`local/store/` + `local/snapshots/`，按内容哈希去重）。因为 blob 按内容复用，这份快照通常**几乎不占额外空间**。

- 它的 id 会出现在恢复结果的 `preRestoreSnapshot` 字段里（`GET /job` 的 `result`），形如 `snap-YYYYMMDD-HHMMSS`；请**当场记下来**。
- 回退用的是**同一套恢复/导出路径**，不是去手工复制某个目录：
  - 插件侧：在快照列表里找到这份 kind 为 `pre-restore` 的快照，先 `dry-run` 再 `apply`（同样要 `confirm: "RESTORE"`）；或者只 `POST /materialize` 把它导出成明文 `tar.gz` 检查内容。
  - 命令行（DSH 没起来也能用）：

    ```sh
    dsh-cloud-recover list      # 列出本地快照，含 kind 为 pre-restore 的那一份及其 id
    ```

    然后拿这个 id 走 `materialize` / `restore`（参数以 `dsh-cloud-recover --help` 为准，实现见 `scripts/dcr.mjs`）。

> CLI 的 `restore --apply` 与侧栏走同一套逻辑：不做活跃会话拦截（只把近 `restoreActiveWindowMinutes` 分钟内被写过的会话数写进结果的 `liveSessions`），
> 但**磁盘空间不足会返回 507** 并在报错里写明还缺多少；恢复完成后同样要重启 DSH。
- 恢复**只写清单里列出的路径**：快照里没有的额外文件**不会被删除**，也不会被清理。

磁盘上没有"再存一份将被覆盖的数据"这回事：多出来的只是一份只含新增内容 blob 的快照，所以不必为 apply 预留整整一份副本的空间，但仍要留出恢复本身要写入的余量。这份快照和日常快照存放在同一个本地仓库里，清理逻辑见 `lib/archive.js`——确认恢复无误之前先别删它。

同时硬约束还规定：清单里的 `files[].p` 必须被限制在 `dshHome` 之内——绝对路径和 `..` 一律拒绝。所以恢复**不会**往 `dshHome` 之外写东西。

## 5. 路径 B：CLI（DSH 没起来时）

CLI 与插件解耦，直接读同一个 `<dataDir>/config.json` 与本地仓库：

```sh
# 插件目录下
node scripts/dcr.mjs --help      # 子命令与参数的权威说明
```

三个子命令：

| 子命令 | 作用 | 何时用 |
| --- | --- | --- |
| `list` | 列出可用的快照（本地、云端） | 先确认"到底有没有快照、哪一版最近" |
| `materialize` | 把某份快照重组成明文 `tar.gz` | 只想取几个文件，或想在别的机器上手工解 |
| `restore` | 执行恢复（写文件前先落一份 `pre-restore` 快照，id 回填到结果里） | DSH 起不来，必须命令行救回来 |

要点：

- 具体参数（快照 id、输出路径、是否云端、口令等）以 `--help` 输出为准，实现见 `scripts/dcr.mjs`；
- 若把包 `link:` 到某个 profile，CLI 也以 `dsh-cloud-recover` 命令名暴露（`package.json` 的 `bin`）；
- 云端快照需要能连上服务器（凭据同样从 `config.json` 读）；
- CLI 在 DSH 之外运行，因此**不需要**控制 API 端口可用。

## 6. 恢复之后：必须重启 DSH

这是最容易漏掉的一步。恢复写回的是**磁盘上的文件**，而正在运行的 DSH 进程：

- 会话、`storages`、profile roster 都已在内存里；
- 有的文件句柄还开着，继续写会把恢复结果覆盖掉。

所以 apply（或 CLI restore）完成后：

1. **重启 DSH**。默认会自动做：`autoRestartAfterRestore`（默认开）在 apply 成功后安排 3 秒后重启，走与 `POST /system/restart { "delaySeconds": 2 }` 相同的机制——插件写 `<dataDir>/restart-dsh.ps1`，用 `cmd /c start /b powershell …` 放出去（**不 detached**）并以隐藏窗口运行；脚本按 exe 路径结束相关进程、等它退出（上限 40 秒）、清 `ELECTRON_RUN_AS_NODE`，再用 `Start-Process` 把 GUI 拉起来；日志在 `<dataDir>/logs/restart.log`。脚本第一行写 `restart helper start`，插件据此确认助手真的跑起来了。
   - 结果里 `autoRestart` 表示已安排自动重启；失败则给 `autoRestartError`，此时手动点恢复区的「立即重启 DSH」。
   - **不想被自动重启打断**：把 `autoRestartAfterRestore` 设为 false，自己择时重启（也可完全退出 DSH 再启动，不是只刷新 GUI；`dsh web` 也要停掉再起）。别拖太久——理由见 §3.2 的"活跃会话"一节。
   - 返回 `{ ok, scriptPath, logPath, exePath, source, delaySeconds }`；`source` 说明可执行文件是怎么推断出来的（`config.restartExePath` / `process.execPath` / `argv[0]` / `argv[2]` / `known-install-path` / `unresolved`）。
   - 推断不出来时返回 409 `RESTART_TARGET_UNKNOWN`，按钮会置灰：在设置里填 `restartExePath`（或 `config.json` 同名键）后重试。`GET /status` 的 `restart.exePath` / `restart.source` 可先用来看它认到了什么。
   - 不想用按钮就手动完全退出再启动（不是只刷新 GUI；`dsh web` 也要停掉再起）。
2. 打开 GUI 抽查：会话列表是否回来了、工作区数量是否合理、插件是否都在 roster 里；
3. 确认无误后再删那份 `pre-restore` 快照（它只是本地仓库里的一条普通快照，用 `dsh-cloud-recover list` 能找到）。

## 7. 恢复前检查清单

- [ ] 目标快照 id 记对了（`snap-YYYYMMDD-HHMMSS`，注意日期与时间都是**本机时间**）
- [ ] 先 `dry-run` 通过（口令对、blob 全、哈希对）
- [ ] 看过 `GET /policy`：`source` 是 `policy`（云端策略生效）、`local`（还没人保存过，用本机值）还是 `unreachable`（这次云端清理会跳过，不会删任何快照）；`version` / `graceMinutes` 符合预期
- [ ] 当前 DSH 已退出（或即将退出），避免边恢复边写
- [ ] 磁盘够：将被覆盖的数据 + 快照内容，两边都要放得下
- [ ] 记下恢复结果里的 `preRestoreSnapshot` id（出问题按 §4 回退）
- [ ] 口令在手（加密快照没口令等于没有快照）
- [ ] 恢复完会重启 DSH

## 8. 常见失败与处置

| 现象 | 原因 | 处置 |
| --- | --- | --- |
| dry-run 失败在 `verify`，报错含「解密失败：口令错误或文件损坏」 | 两种可能：① **口令不对**（全部 blob 都失败）；② **历史 salt 混用**（一部分成功、一部分失败，失败数常恰好等于"上次已存在、被跳过上传"的数量） | 先看成功/失败比例：全部失败就换对 `passphrase`；部分失败则升级到 0.1.8 及以上后**重新执行恢复**（会自动用历史 salt 回退），不需要重新上传 |
| dry-run 成功但结果里 `legacyBlobs > 0` | 有 blob 是用**历史 salt** 解开的 | 属正常回退，不代表数据损坏：内容已通过 SHA-256 校验。日志里也会注明用了多少个 |
| dry-run 失败在 `download` | 云端不可达 / 凭据失效 | 先「测试连接」；或改用本地快照 `where: "local"` |
| apply 400 | 少了 `confirm: "RESTORE"` | 按 §3.2 带上；页面版则勾选确认框并输入 `RESTORE` |
| 重启按钮置灰 / 返回 409（`RESTART_TARGET_UNKNOWN`） | 推断不出 DSH 的可执行文件 | 在设置里填 `restartExePath`（或 `config.json` 同名键），再点「立即重启 DSH」；细节看 `<dataDir>/logs/restart.log` |
| apply 507（`ENOSPC_PREFLIGHT`） | 数据目录所在卷放不下还没下载的 blob | 腾空间、改用 `where: "local"`，或 `POST /datadir` 换卷（§3.2 磁盘预检） |
| apply 中途失败 | 磁盘不足 / 路径被占用 / 权限 | 关掉占用进程、腾空间、换管理员权限后重试；先看 `<dataDir>/logs/recover.log` |
| apply 后 GUI 数据没变 | 没重启 DSH | 停掉进程再起（§6） |
| 恢复结果和预期不符，想退回去 | 选错了快照，或内容集当次不全 | 拿 `preRestoreSnapshot` 的 id 按 §4 走一遍恢复，然后重启 DSH |
| 恢复后某个会话尾部少了几行 | 快照是在该会话写入过程中抓取的，拿到的是那一刻的前缀 | 不是数据损坏：用下一份快照再看，或对最新快照重新 apply |
| 恢复后会话数明显不对 | 选了更旧的快照，或内容集当时关掉了 `sessions` | 看清单里的 `scopes` 字段；换正确的快照重来 |

## 9. 再强调一次边界

- **本次交付没有执行过任何恢复**：以上是设计与契约描述的使用路径，不是"已验证的实测流程"。第一次 apply 请在有 `pre-restore` 快照兜底、且数据不重要的环境里先练。
- 快照恢复的是**内容集里的内容**（默认：会话、storages、profile 配置、根级小文件、插件数据、凭据文件）；附件、皮肤、`node_modules`、`dsh-runtimes` 默认不在内，恢复后需要自己重装/重下。
- 恢复**不重建** `node_modules`：`profiles/<p>/node_modules` 没备份时，恢复完请在 profile 里 `pnpm install`。
- 恢复出的某个会话若**尾部缺几行**，原因通常是快照正好在该会话写入过程中抓取（会话日志是追加写的流，快照只能拿到读取那一刻的前缀），**不是数据损坏**；下一份快照会把它补齐。
