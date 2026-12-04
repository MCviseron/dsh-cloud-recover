# 参与开发

感谢你愿意改进 `dsh-cloud-recover`。这是一个 DeepSeek Harness（DSH）插件，做的是 `~/.dsh` 的内容寻址快照与异地加密备份，所以它比一般工具更在意**不破坏用户数据**：任何可能覆盖用户文件的改动，都需要比功能本身更严的审视。

## 1. 先读契约

**[docs/CONTRACT.md](./docs/CONTRACT.md) 是唯一权威。** Host 半边（`lib/*.js`）与浏览器半边（`lib/client.js`）都只依赖其中写下的形状。

- 想改字段、路径、HTTP 路由、清单 schema、页面结构：**先改契约，再改代码**，并在同一个 PR 里带上文档改动。
- 契约没写的实现细节（内部函数名、日志格式）不要写进文档，指到源码即可（例如 "见 `lib/transport.js`"）。

## 2. 环境

| 项 | 要求 |
| --- | --- |
| Node.js | `^22.19.0 || >=24` |
| pnpm | `10.6.3`（见 `package.json` 的 `packageManager`） |
| 运行时依赖 | `ssh2`（唯一的 dependencies；新增依赖请在 Issue 里先讨论） |
| 对等依赖 | `@deepseek-ai/cordis` |

```sh
git clone https://github.com/MCviseron/dsh-cloud-recover.git
cd dsh-cloud-recover
pnpm install
pnpm test          # 等价于 node --test test/
```

## 3. 代码地图

```text
lib/index.js        Host 入口：name / DEFAULT_CONFIG / apply(ctx)
lib/config.js       配置加载、默认值、脱敏、时间解析
lib/crypto.js       scrypt 派生 + AES-256-GCM 分块封装
lib/stats.js        扫描 DSH 状态（会话/工作区/插件/任务数）+ 内容集
lib/store.js        本地快照仓库（blob 去重 + manifest）
lib/transport.js    ssh2 SFTP：连接/上传/列举/下载/删除/探测
lib/archive.js      快照构建、上传、保留策略、清理
lib/restore.js      恢复：dry-run / apply（先落 pre-restore 安全副本）
lib/server.js       回环 HTTP API
lib/scheduler.js    每日定时 + 错过补跑
lib/client.js       浏览器半边：侧栏按钮 + 一级页面
scripts/dcr.mjs     CLI：DSH 没起来也能 list / materialize / restore
```

包是 ESM（`"type": "module"`），入口 `lib/index.js`，`bin` 是 `scripts/dcr.mjs`。

## 4. 硬约束（改动前请确认不会破）

以下来自契约 §7，属于 PR 会被直接拒绝的红线：

1. 控制 API **只监听 `127.0.0.1`**，不得对外暴露；
2. 任何 `apply` 恢复前必须先把将被覆盖的路径复制到 `<dataDir>/pre-restore/<id>-<ts>/`；
3. 清单 `files[].p` 必须限制在 `dshHome` 之内，拒绝 `..` 与绝对路径；
4. 上传必须跳过远端已存在的 blob（SFTP `stat`），保证增量；
5. 清理只删本插件命名空间内的 `snapshots/*.json` 与不被任何保留清单引用的 `store/*`；
6. 不读取、不依赖其它插件的内部状态；
7. **不修改参考实现 `D:/Program/QQ-Bot-Class/dsh-bot/plugin`**（它只作样式与注册方式的只读参考）。

## 5. 测试

- 测试用 Node 内置 runner：`pnpm test`（`node --test test/`）。
- 新增或修改行为时**必须**补测试，尤其是：清单往返、blob 去重、路径逃逸拒绝、保留策略边界、脱敏规则（`remote.password` / `encryption.passphrase` 恒返回空串 + 布尔位）。
- 涉及网络的部分请用本地假 SFTP 或注入桩，不要在 CI 里连真实主机。
- 提交前请确认：`pnpm test` 全绿；`node --check` 过一遍改动文件。

## 6. 文档同步清单

改到用户可见的东西时，这些文件要一起对齐（它们就是仓库对外的全部文档）：

- `README.md`（中文，主入口）与 `README.en.md`（英文，内容对齐、不要逐句直译腔）；
- `docs/SERVER-SETUP.md`、`docs/CLIENT-SETUP.md`、`docs/RESTORE.md`、`docs/FAQ.md`；
- `SECURITY.md`（安全模型或取舍变了就改）；
- `CHANGELOG.md`（Keep a Changelog 格式，按 `Added / Changed / Fixed / Security` 分组）。

文档里的**每一个配置键都必须能在 [CONTRACT.md](./CONTRACT.md) §2 找到同名键**；默认值以 `lib/config.js` 为唯一权威。

## 7. 凭据卫生

提交前自查：

- 不提交 `config.json`、`keys/`、`local/`、`logs/`、`pre-restore/`（已在 `.gitignore` 覆盖的部分继续保持）；
- 文档与测试里**不出现任何真实地址、账号、口令、AK/SK**，用 `<尖括号占位>`；
- 不把云厂商 API 密钥塞进任何插件配置或测试夹具。

## 8. 提交与 PR

- 提交信息用祈使句，一次提交一件事；
- PR 描述写清：问题、方案、**对用户数据的影响面**、验证方式（命令与输出）；
- 涉及页面改动的 PR 请附**改动前后**截图（同一场景、同一窗口宽度、同一主题）；纯文案或纯逻辑改动不需要；
- `CHANGELOG.md` 加一条；
- 破坏契约的改动请单独开 Issue 先讨论，不要夹带在功能 PR 里。

## 9. 许可

本项目以 [Apache-2.0](./LICENSE) 发布。提交 PR 即表示你同意以同一许可提供你的贡献。
