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
| DSH 起不来 / GUI 打不开 / 系统没装 node / 想在裸机上恢复 | CLI | `scripts/dcr.mjs`（8 个命令：`list`/`backup`/`verify`/`restore`/`repair`/`materialize`/`logs`/`help`，逐条见 §5） |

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

    然后拿这个 id 走 `materialize` / `restore`（完整命令、参数与无 node 环境的跑法见 §5）：
    ```sh
    dsh-cloud-recover materialize --id <pre-restore 的 id> --out "D:\rollback.tar.gz"
    dsh-cloud-recover restore --id <pre-restore 的 id> --where local --apply --yes
    ```

> CLI 的 `restore --apply` 与侧栏走同一套逻辑：不做活跃会话拦截（只把近 `restoreActiveWindowMinutes` 分钟内被写过的会话数写进结果的 `liveSessions`），
> 但**磁盘空间不足会返回 507** 并在报错里写明还缺多少；恢复完成后同样要重启 DSH。
- 恢复**只写清单里列出的路径**：快照里没有的额外文件**不会被删除**，也不会被清理。

磁盘上没有"再存一份将被覆盖的数据"这回事：多出来的只是一份只含新增内容 blob 的快照，所以不必为 apply 预留整整一份副本的空间，但仍要留出恢复本身要写入的余量。这份快照和日常快照存放在同一个本地仓库里，清理逻辑见 `lib/archive.js`——确认恢复无误之前先别删它。

同时硬约束还规定：清单里的 `files[].p` 必须被限制在 `dshHome` 之内——绝对路径和 `..` 一律拒绝。所以恢复**不会**往 `dshHome` 之外写东西。

## 5. 路径 B：CLI（DSH 打不开、甚至系统没装 node 时）

CLI 与插件 Host 解耦：它直接读同一份 `config.json` 与本地仓库，自己连服务器、自己解密回填，**不需要 DSH 进程、不需要控制 API 端口（39070）可用**。这正是"桌面端打不开"时的救命路径。本节把定位、命令、参数、无 node 环境、完整顺序逐条写清，照着做即可。

> 实现唯一权威：`scripts/dcr.mjs`（命令与参数）、`lib/config.js` 的 `resolvePaths`（路径）、`lib/engine.js`（行为）。本节所有路径/命令/参数均与当前代码（0.2.1）核对一致。

### 5.1 插件目录与相关文件在哪

**先定位插件目录。** 插件以 `link:` 或 npm 安装进某个 profile 的 `node_modules`，CLI 脚本就在其中的 `scripts/dcr.mjs`。定位方式（任选其一，按可靠性排序）：

1. **从 profile 的 node_modules 找**（最通用）。profile 目录默认在 `<DSH home>/profiles/<profile>`，`<profile>` 默认 `desktop`（可被环境变量 `DSH_PROFILE` 覆盖）：
   - Windows：`%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-cloud-recover`
   - macOS：`~/.dsh/profiles/desktop/node_modules/dsh-cloud-recover`（代码用 `homedir()/.dsh`，macOS 即 `/Users/<用户>/.dsh`；与 Linux 同规则，无 Library/Application Support 分支）
   - Linux：`~/.dsh/profiles/desktop/node_modules/dsh-cloud-recover`
   - `link:` 安装时该路径是一个 junction/符号链接，指向真实源码目录。本机实测：`C:\Users\25639\.dsh\profiles\desktop\node_modules\dsh-cloud-recover` → 真实路径 `D:\Program\DSH-Plugin-Class\dsh-cloud-recover`。用 `node -e "console.log(require('fs').realpathSync('<该路径>'))"` 可解析出真实目录。
2. **从源码仓库找**（你自己 clone 的位置）：本机为 `D:\Program\DSH-Plugin-Class\dsh-cloud-recover`。CLI 即 `<该目录>\scripts\dcr.mjs`。
3. **npm 全局安装时**：`npm root -g` 给出全局 node_modules，插件在其下 `dsh-cloud-recover`；此时命令名 `dsh-cloud-recover` 已在 PATH（`package.json` 的 `bin`）。

> 下文用 `<PLUGIN>` 代指定位到的插件目录（含 `scripts/`、`lib/`、`node_modules/`）。**CLI 必须在 `<PLUGIN>` 下运行，或把脚本路径写全**，否则 `import '../lib/...'` 与 `ssh2` 依赖解析不到。

**相关文件位置**（均由 `lib/config.js` `resolvePaths` 决定，跨平台只用 `homedir()` 拼接）：

| 文件/目录 | 默认位置 | 说明 |
| --- | --- | --- |
| DSH 数据目录（`home`） | `$DSH_HOME` 或 `~/.dsh` | 恢复写回的目标。Windows `%USERPROFILE%\.dsh`；macOS/Linux `~/.dsh` |
| 插件配置目录（`configDir`） | `~/dsh-cloud-recover`（**固定，不随数据迁移移动**） | `config.json` 永远在这里 |
| 配置文件 | `<configDir>/config.json` | 含远端凭据与加密口令（权限 0600）。默认 `<configDir>` = `<dataDir>` |
| 数据目录（`dataDir`） | 默认 = `configDir`；可被 `config.dataDir` 或 `POST /datadir` 迁到别的盘 | 存放大块数据 |
| 本地快照清单 | `<dataDir>/local/snapshots/<id>.json` | 明文，含路径与哈希 |
| 本地 blob 仓库 | `<dataDir>/local/store/<sha前2位>/<sha256>` | **明文**、跨快照共享，别手删 |
| SSH 密钥对 | `<dataDir>/keys/id_ed25519`（及 `.pub`） | 首次运行由 `ssh-keygen` 生成 |
| 运行日志 | `<dataDir>/logs/recover.log` | `logs` 命令读它 |
| 重启日志/脚本 | `<dataDir>/logs/restart.log`、`<dataDir>/restart-dsh.ps1` | 自动重启用（Windows） |
| 调度状态 | `<dataDir>/state.json` | 上次/下次备份时间 |
| 恢复回收目录 | `<dataDir>/restore-trash/<快照id>/` | apply 第④段移出的孤儿文件（不是删除） |
| 导出目录 | `<dataDir>/exports/<id>.tar.gz` | `materialize` 默认输出 |
| 云端布局 | 服务器 `<remote.root>/snapshots/<id>.json` + `.meta`、`<remote.root>/store/<ab>/<sha>.dcr`、`<remote.root>/policy.json` | `remote.root` 默认 `dsh-backups`；blob 为 AES-256-GCM 密文 |

本机实测默认值：`configDir` = `dataDir` = `C:\Users\25639\dsh-cloud-recover`，`home` = `C:\Users\25639\.dsh`。

> **config.json 与 dataDir 的关系（容易踩）**：Host 把 `config.json` 写在固定的 `configDir`（`~/dsh-cloud-recover`），而 CLI 默认从 `dataDir` 读配置。默认两者相同，没问题；**若你迁移过数据目录**，`config.json` 仍在 `~/dsh-cloud-recover`，CLI 不带参数时也从这里读（正确）。但如果你显式 `--data-dir <迁移后的目录>`，CLI 会去那个目录找 `config.json`（那里没有）→ 读到空配置 → 连不上云端。迁移过数据目录时，**不要**用 `--data-dir` 指向新盘来找配置；让 CLI 用默认 `configDir` 读配置，它会自动按 `config.dataDir` 定位 blob。

### 5.2 用哪个 node 跑（系统没装 node 怎么办）

CLI 是纯 Node ESM 脚本，需要一个 Node ≥ 22.19（`package.json` `engines`：`^22.19.0 || >=24`）。按可用性依次选：

**① 系统已装 node**（最简单）：
```sh
cd <PLUGIN>
node scripts/dcr.mjs list
```

**② 系统没装 node —— 用 DSH 桌面端自带的 Electron 当 node（推荐，已实测）**：
DSH 桌面端是 Electron 应用，其可执行文件内嵌 Node。设环境变量 `ELECTRON_RUN_AS_NODE=1` 后，该 exe 就变成一个纯 node 解释器，**无需系统安装 node、无需 dsh-runtimes**。本机实测 `ELECTRON_RUN_AS_NODE=1 "D:\DeepSeek Harness\DeepSeek Harness.exe" -e "console.log(process.version)"` 输出 `v24.21.0`，且用它跑 `scripts/dcr.mjs help`/`list` 均成功（ssh2 依赖正常解析）。

- **Windows exe 位置**（`lib/system.js` `commonInstallPaths` 的探测顺序，命中即用）：
  1. `D:\DeepSeek Harness\DeepSeek Harness.exe`
  2. `C:\Program Files\DeepSeek Harness\DeepSeek Harness.exe`
  3. `%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe`
  4. `%PROGRAMFILES%\DeepSeek Harness\DeepSeek Harness.exe`
  本机实测命中第 1 个。也可在 `config.json` 的 `restartExePath` 里看你自定义的路径。
- **调用写法**（把 `<EXE>` 换成上面命中的路径，`<PLUGIN>` 换成 5.1 定位的目录）：
  - PowerShell：
    ```powershell
    $env:ELECTRON_RUN_AS_NODE = "1"
    & "<EXE>" "<PLUGIN>\scripts\dcr.mjs" list
    ```
  - cmd：
    ```bat
    set ELECTRON_RUN_AS_NODE=1
    "<EXE>" "<PLUGIN>\scripts\dcr.mjs" list
    ```
  - Git Bash / MSYS：
    ```sh
    ELECTRON_RUN_AS_NODE=1 "/d/DeepSeek Harness/DeepSeek Harness.exe" "/d/.../scripts/dcr.mjs" list
    ```
  - **跑完记得清掉变量**（否则后续普通启动会变成 node 模式）：PowerShell `Remove-Item Env:ELECTRON_RUN_AS_NODE`；cmd `set ELECTRON_RUN_AS_NODE=`。
- **macOS / Linux 的 Electron exe 路径**：`ELECTRON_RUN_AS_NODE` 机制跨平台通用，但本机只核实了 Windows。macOS 通常在 `/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness`、Linux 取决于安装方式——**具体路径待确认**（请在该机器上找到 DSH 主程序后套用同样的 `ELECTRON_RUN_AS_NODE=1 <主程序> <PLUGIN>/scripts/dcr.mjs ...` 写法）。

**③ DSH 下载的运行时 node（备选，注意它可能在灾难时恰好缺失）**：
`load_workspace_dependencies` 报告的 node 在 `<DSH home>/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe`（本机实测存在，v24.21.0）。**但它位于 `~/.dsh` 内部——正是你要恢复/可能已损坏的目录**，且是按需下载的运行时，全新或损坏的安装里可能没有。所以它只能当备选，不能当"无 node 环境"的可靠答案；可靠答案是 ②。
```bat
"%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" "<PLUGIN>\scripts\dcr.mjs" list
```

**④ 完全没有可用 node（连桌面端 exe 都没有）**：CLI 无法运行。可行路径：
- 在**另一台能用的机器**上准备好本插件（最省事：把 DSH 已装好的整个 `<PLUGIN>` 连同 `node_modules` 拷来；或在那台机器上用 npm/pnpm 装好），把 `config.json`（含远端凭据/口令）拷过去，用 CLI 从云端 `materialize` 出明文 `tar.gz`，再手工把内容拷回故障机的 `~/.dsh`；
- 或先修复/重装 DSH 桌面端（拿到 Electron exe），回到 ②。
- 本地 blob 是**明文**（`local/store/`），若故障机本地仓库还在，也可在别的机器上按清单 `files[].p`/`h` 手工拼回（`materialize` 就是自动化这件事）。

**依赖（ssh2）与"没有 npm"怎么办**（光有 node 还不够，这一节专门讲依赖）：

- **CLI 硬依赖 ssh2**：`lib/transport.js` 顶层 `import ssh2 from 'ssh2'`，而 engine→transport、dcr→engine，所以**任何命令（包括纯本地的 list / restore --where local / materialize）都需要 `<PLUGIN>/node_modules/ssh2` 存在**；缺它会在 import 阶段直接崩，与是否连云端无关。
- **通常不用你装**：DSH 安装插件时已用 pnpm 装好依赖，`node_modules/ssh2` 已在。直接用上面 ② 的 Electron-node 跑现成脚本即可，**全程不需要 npm**。
- **DSH 不带 npm，但带 pnpm**（本机实测）：
  - npm：dsh-runtimes 的 node 发行版被精简到只有 `node.exe`，无 `npm-cli.js`；Electron 内嵌 node 也不含 npm（`require.resolve('npm')` → MODULE_NOT_FOUND）。**别指望在裸 VM 上 `npm i`**。
  - pnpm：在 `<DSH home>/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs`（本机实测 11.28.5），可用 Electron-node 跑：
    ```powershell
    $env:ELECTRON_RUN_AS_NODE = "1"
    & "<EXE>" "<DSH home>\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs" --version
    ```
  - 若 ssh2 缺失且能联网，用自带 pnpm 在 `<PLUGIN>` 下装生产依赖（需要网络与 registry；装完清掉 `ELECTRON_RUN_AS_NODE`）：
    ```powershell
    cd <PLUGIN>
    & "<EXE>" "<DSH home>\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs" install --prod
    ```
- **离线 / 无 pnpm 也能救：拷贝整个插件目录（含 node_modules）**。ssh2 核心是纯 JS（依赖 `asn1`、`bcrypt-pbkdf` 均纯 JS）；可选原生加速 `cpu-features` 是 `try { require('cpu-features')() } catch {}`，缺它自动纯 JS 回退（本机就没装 cpu-features，SFTP 一直正常）。所以从一台能用的机器把整个 `<PLUGIN>`（连同 `node_modules/ssh2` 及其依赖）拷到故障机，再用 Electron-node 跑即可，**无需 npm / pnpm / 网络**。注意拷 node_modules 整体，别只拷 ssh2 而漏了 asn1 / bcrypt-pbkdf。
- **优先级小结**：① 用 DSH 已装好的依赖直接跑（最常见，无需任何安装）→ ② 缺依赖且联网：自带 pnpm `install --prod` → ③ 离线：整机拷贝 `<PLUGIN>` + node_modules。
### 5.3 全部命令逐条（与 `scripts/dcr.mjs` 一致）

通用约定：
- 命令名是第一个位置参数；**不给命令时默认 `list`**。
- 全局选项：`--data-dir <路径>`（覆盖数据目录，默认 `~/dsh-cloud-recover`）、`--home <路径>`（覆盖 DSH 目录，默认 `$DSH_HOME` 或 `~/.dsh`）、`--where <cloud|local>`（快照来源，verify/restore/repair 默认 `cloud`）、`--id <快照id>`、`--help`。
- 选项解析：`--flag` 后若紧跟另一个 `--` 或无值，视为布尔 `true`；否则取其后一个 token 为值。
- 退出码：`0` 成功；`1` 未捕获错误；`2` verify 发现缺失 blob / restore 用了 `--apply` 却没 `--yes` / 未知命令。
- 每条命令开头都会打印 `数据目录：...` 与 `DSH 目录：...`，先核对这两行是不是你预期的路径。
- 凭据与口令**全部来自 `config.json`**（`remote.*`、`encryption.passphrase`/`passphraseEnv`）；CLI 目前**没有**覆盖它们的命令行参数（见 5.5 缺口）。`encryption.passphraseEnv` 指定的环境变量优先于存储的口令。

下面 `<NODE>` 代表 5.2 选定的解释器（`node`、或 `ELECTRON_RUN_AS_NODE=1 "<EXE>"`、或运行时 node.exe）。示例统一在 `<PLUGIN>` 目录下执行。

#### list（默认命令）
- **作用**：列出本地与云端快照，并显示自动备份状态。
- **参数**：无专有参数（可用全局 `--data-dir`/`--home`）。
- **默认行为**：数据目录不存在时打印"数据目录不存在，插件尚未运行过"并返回；云端不可达时打印"云端快照：不可达（原因）"，本地部分照常显示。
- **输出含义**：每行 = 快照 id、创建时间（本机时间，截到秒）、会话数、插件数、任务数、大小、标记（`auto/manual · 加密/明文 · 已上传/仅本地`）。
- **示例**：
  ```sh
  <NODE> scripts/dcr.mjs list
  ```
  真实输出（本机）：
  ```text
  数据目录：C:\Users\25639\dsh-cloud-recover
  DSH 目录：C:\Users\25639\.dsh
  本地快照（3 份）
    snap-20261208-220015  2026-12-08T22:00:31  会话 289  插件 23  任务 12  959 MB  auto · 加密 · 已上传
    ...
  云端快照（6 份）
    ...
  自动备份：每天 22:00，下次 ...
  ```

#### backup
- **作用**：立刻做一份手动快照（等同侧栏"立即备份"）。
- **参数**：`--no-upload`（布尔，强制不上传）。
- **默认行为**：不带 `--no-upload` 时按 `config.uploadEnabled` 决定是否上传云端。
- **输出含义**：打印任务 id、快照 id/文件数/大小；若上传，打印"云端：新传 N 个 blob，跳过 M"。
- **示例**：
  ```sh
  <NODE> scripts/dcr.mjs backup --no-upload
  ```

#### verify
- **作用**：对某份快照做"下载 + 解密 + 逐 blob 校验哈希"，**不写任何文件**（等同侧栏 dry-run 完整校验）。
- **参数**：`--id <快照>`（必填）、`--where <cloud|local>`（默认 cloud）。
- **默认行为**：`mode=dry-run, verify=true`。
- **输出含义**：打印结果 JSON（含 `verified`、`missing`、`legacyBlobs` 等）；**`missing` 非空时退出码 2**。
- **示例**：
  ```sh
  <NODE> scripts/dcr.mjs verify --id snap-20261208-220015 --where cloud
  ```

#### restore
- **作用**：恢复快照。默认 dry-run（只校验不写）；`--apply` 才真正回填。
- **参数**：`--id <快照>`（必填）、`--apply`（布尔）、`--yes`（布尔，apply 的安全确认）、`--acknowledge-active`（布尔，兼容保留）、`--where <cloud|local>`（默认 cloud）。
- **默认行为**：
  - 不带 `--apply` → dry-run，输出结果 JSON，不写文件。
  - 带 `--apply` 但**不带 `--yes`** → 拒绝执行，打印提示，退出码 2。
  - 带 `--apply --yes` → 以 `confirm='RESTORE'` 执行四段式恢复（预下载校验 → pre-restore 快照 → 本地回填 → 移出孤儿），输出结果 JSON，并打印"回填完成，请完全退出并重启 DSH。"。
  - **活跃会话不再拦截**（0.1.14 起）：`--acknowledge-active` 现已**非必需**（保留兼容；引擎内部恒按已确认处理，只把近 `restoreActiveWindowMinutes` 分钟内被写过的会话数记进结果 `liveSessions`）。注意 `scripts/dcr.mjs` 的 `--help` 文本里"服务端会拒绝（409）"是**过时措辞**，实际不再返回 409。
  - **自动重启**：apply 成功后按 `config.autoRestartAfterRestore`（默认开）尝试重启 DSH（Windows 机制，见 §6）；结果含 `autoRestart` 或 `autoRestartError`。不想自动重启就把该配置设 false。
- **输出含义**：结果 JSON 含 `restored`（写入文件数）、`failedCount`、`preRestoreSnapshot`（安全快照 id，可能为 null）、`extraneousMoved`/`extraneousTrash`、`liveSessions`、`autoRestart`/`autoRestartError`。
- **示例**（先干跑，再真恢复）：
  ```sh
  <NODE> scripts/dcr.mjs restore --id snap-20261208-220015 --where cloud
  <NODE> scripts/dcr.mjs restore --id snap-20261208-220015 --where cloud --apply --yes
  ```
- **安全恢复到别处（不覆盖真实 ~/.dsh）**：用 `--home` 把目标改到空目录，先检查内容：
  ```sh
  <NODE> scripts/dcr.mjs restore --id snap-20261208-220015 --apply --yes --home "D:\restore-check"
  ```
  回填会写进 `D:\restore-check` 而非 `~/.dsh`（`safeJoin` 仍限制在该目录内）。确认无误后再对真实 `~/.dsh` 恢复。

#### repair
- **作用**：修复"用失传 salt 封住、已知 salt 都解不开"的云端 blob——用本机文件内容按当前密钥重新加密覆盖。
- **参数**：`--id <快照>`（必填）、`--apply`（布尔，默认 dry-run）、`--older-than <ISO时间>`（只检查该时刻之前上传的 blob，大幅加速）、`--where`（默认 cloud）。
- **默认行为**：dry-run 只报告不动云端；`--apply` 才覆盖。
- **输出含义**：打印"检查 N 个 blob，损坏 X，已修复 Y，无法修复 Z"，并列出至多 20 条无法修复项；dry-run 末尾提示加 `--apply`。
- **示例**：
  ```sh
  <NODE> scripts/dcr.mjs repair --id snap-20261208-220015 --older-than 2026-12-04T01:35:49+08:00
  <NODE> scripts/dcr.mjs repair --id snap-20261208-220015 --older-than 2026-12-04T01:35:49+08:00 --apply
  ```

#### materialize
- **作用**：把某份快照引用的**本地** blob 重组为明文 `tar.gz`，不碰 `dshHome`。适合只取几个文件、或拿到别的机器手工解。
- **参数**：`--id <快照>`（必填）、`--out <file.tar.gz>`（输出路径，默认 `<dataDir>/exports/<id>.tar.gz`）。
- **默认行为**：需要本地已有全部 blob（云端快照请先 `verify`/`restore --where cloud` 把 blob 下齐，或先对本地快照操作）。
- **输出含义**：打印"已导出：<路径>（<大小>，<文件数> 个文件）"。**生成物是明文，用完记得删。**
- **示例**：
  ```sh
  <NODE> scripts/dcr.mjs materialize --id snap-20261208-220015 --out "D:\snap.tar.gz"
  ```

#### logs
- **作用**：打印插件运行日志尾部。
- **参数**：`--lines <N>`（默认 200）。
- **输出含义**：逐行输出 `<dataDir>/logs/recover.log` 的最后 N 行。
- **示例**：
  ```sh
  <NODE> scripts/dcr.mjs logs --lines 100
  ```

#### help
- **作用**：打印内置帮助。`--help` 等价。
- **示例**：
  ```sh
  <NODE> scripts/dcr.mjs help
  ```
- **注意**：内置帮助里 restore 的"409/--acknowledge-active"措辞过时（见上），以本节为准。

### 5.4 从零到恢复成功的完整顺序

前提：DSH 桌面端打不开。目标：把云端最新快照恢复回 `~/.dsh`。

1. **定位插件目录 `<PLUGIN>`**（5.1）。本机例：`D:\Program\DSH-Plugin-Class\dsh-cloud-recover`。 **同时确认依赖在**：`<PLUGIN>\node_modules\ssh2` 存在（DSH 装插件时已装好）；缺它任何命令都会崩，按 5.2「依赖与没有 npm」节用自带 pnpm 或整机拷贝补齐。
2. **选定 node 解释器 `<NODE>`**（5.2）。系统无 node 时用 Electron：
   ```powershell
   $env:ELECTRON_RUN_AS_NODE = "1"
   # 之后用 & "D:\DeepSeek Harness\DeepSeek Harness.exe" 代替 <NODE>
   ```
3. **确认配置在**：检查 `%USERPROFILE%\dsh-cloud-recover\config.json` 存在且含 `remote.host` 与加密口令。
   - 若 config.json 丢失/损坏：CLI 会读到空配置、连不上云端。此时**手工重建**一份最小 config.json（远端凭据 + 口令），或从备份/另一台机器拷回。最小示例（按你的真实值填）：
     ```json
     {
       "remote": { "host": "159.75.130.207", "port": 22, "user": "root", "authMode": "password", "password": "<你的SSH密码>", "root": "dsh-backups" },
       "encryption": { "enabled": true, "passphrase": "<你的加密口令>" }
     }
     ```
     放到 `%USERPROFILE%\dsh-cloud-recover\config.json`。用密钥认证则 `authMode:"key"` 并给 `keyPath`。（CLI 无凭据覆盖参数，见 5.5。）
4. **列快照、选 id**：
   ```sh
   <NODE> scripts/dcr.mjs list
   ```
   记下要恢复的 `snap-YYYYMMDD-HHMMSS`（时间是本机时间）。
5. **干跑校验**（不写文件，验证口令/blob/哈希）：
   ```sh
   <NODE> scripts/dcr.mjs verify --id <快照id> --where cloud
   ```
   退出码 0 且 `missing` 为空才继续。若报"解密失败"：全部失败=口令错；部分失败=历史 salt，升级 ≥0.1.8 后重跑（自动回退），必要时 `repair`。
6. **（可选）先恢复到空目录检查**：
   ```sh
   <NODE> scripts/dcr.mjs restore --id <快照id> --apply --yes --home "D:\restore-check"
   ```
7. **正式恢复**（写回真实 `~/.dsh`）：
   ```sh
   <NODE> scripts/dcr.mjs restore --id <快照id> --where cloud --apply --yes
   ```
   记下结果里的 `preRestoreSnapshot` id（出问题可回退）。
8. **重启 DSH**：apply 默认已安排自动重启（Windows）。若 `autoRestartError` 或在非 Windows 平台，**手动完全退出再启动** DSH（不是只刷新 GUI）。
9. **抽查**：会话列表、工作区数量、插件 roster 是否回来。确认无误后再删 `pre-restore` 快照。
10. **清理**：若用了 Electron-node，清掉 `ELECTRON_RUN_AS_NODE`；删掉 materialize 产生的明文 tar.gz（若有）。

### 5.5 命令缺口（对照恢复所需能力）与提议

现有 8 命令覆盖了"列快照 / 校验 / 恢复 / 修复坏 blob / 导出 / 看日志"，**对"config.json 完好、只是 DSH 起不来"的常见灾难已经够用**。但对照"彻底灾难"仍有缺口，明确列出：

| 缺口 | 影响 | 现状 workaround | 提议（**属功能新增，需你同意后才实现**） |
| --- | --- | --- | --- |
| **CLI 无法覆盖远端凭据/口令** | config.json 丢失或损坏时，CLI 读空配置 → 连不上云端、解不开密文，无法恢复 | 手工重建/拷贝 config.json（5.4 第 3 步）；口令可用 `encryption.passphraseEnv` 指定的环境变量提供 | 给 verify/restore/repair/list 加 `--host/--port/--user/--password/--key/--passphrase` 覆盖参数，或加 `config` 子命令查看/临时注入 |
| **无 `status`/`config` 查看命令** | 命令行下看不到远端可达性、脱敏配置、重启目标 | `list` 只给调度状态；其余靠 GUI 或直接读 config.json | 加 `status` 子命令（复用 `engine.status()`，脱敏输出） |
| **CLI 不能删除快照** | 想在命令行清理坏快照/旧快照时做不到 | 用 GUI 删除，或手工删清单文件（不推荐） | 加 `delete --id <s> --where <...>` 子命令 |
| **restore 无 `--no-restart`** | 不想被自动重启打断时只能改 config.json | 设 `autoRestartAfterRestore:false` | 加 `--no-restart` 布尔覆盖 |
| **自动重启仅 Windows** | mac/Linux 上 apply 后不会自动重启 | 手动重启 | 非 Windows 的重启机制（属另一功能，单列） |

> 以上提议**尚未实现**。按发布纪律，补新命令属功能新增（大版本），需先经你同意。本节只如实指出缺口与方案。

### 5.6 CLI 注意事项

- **必须在 `<PLUGIN>` 下运行或写全脚本路径**，否则相对 import 与 ssh2 解析失败。
- **凭据来源唯一是 config.json**（口令可经 `passphraseEnv` 环境变量）；CLI 不读 GUI 的临时输入。
- **`--home` 会改变恢复目标**：可用于安全恢复到空目录；正式恢复务必确认 `DSH 目录：` 那行是真实 `~/.dsh`。
- **apply 会触发自动重启**（默认开，Windows）；灾难场景下若 DSH 本就起不来，重启可能失败并记 `autoRestartError`，不影响已回填的数据。
- **云端操作需要网络与正确凭据**；本地操作（`--where local`、materialize 本地快照）不需要网络。
- CLI 不需要控制 API 端口，也不依赖 DSH 进程——这正是它适合灾难恢复的原因。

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
