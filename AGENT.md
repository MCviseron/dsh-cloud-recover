# AGENT.md — 给 AI 协作者的入口

**动手前必读，按顺序。** 这里的每一条都对应过真实事故，不是装饰。

## 文档地图

| 文件 | 作用 | 什么时候读 |
|---|---|---|
| `docs/WORKFLOW.md` | **九步工作流程**（修改→代码检测→实机测试→发布分级→梳理文档→推送+tag 或本地暂存→gh 补 release→等 npm 成功→输出）与发布纪律。**任何改动与发布都按它走** | 每次收到修改指令时 |
| `docs/CONTRACT.md` | 唯一权威契约：路由、请求/响应字段、错误码、硬约束 | 改 Host 或前端、加路由、改字段名时 |
| `docs/RELEASING.md` | 发布机制细节（tag 触发 trustpublish、校验窗口） | 发布相关操作前 |
| `docs/RESTORE.md` / `FAQ.md` | 恢复链路与常见处置 | 碰恢复/清理逻辑时 |
| `CHANGELOG.md` | 每个版本的权威记录；GitHub Release 正文从它提取 | 发布时 |

## 发布纪律（与 WORKFLOW 第 4 步配套）

- **修复类补丁版（0.1.x）**：可直接发布，无需询问。
- **新增功能的大版本（0.2.0 等）**：必须先征得用户同意。
- npm 发布随 tag 触发（GitHub Actions trusted publishing，OIDC，无 token）。
- GitHub Release 由 CI 自动创建（`publish.yml` 在 npm 校验通过后从 CHANGELOG 提取正文并 `gh release create`，已存在则跳过）；本地 `gh`（D:\GitHubCLI\bin）仅作断网/补录兜底。
- release 正文只走 GitHub Release 与 CHANGELOG，**不写桌面文件**。

## 历史教训（为什么这些文档存在）

- 0.1.4/0.1.5 插件加载失败：入口用了再导出却没建局部绑定 → 现在有 `test/entry.test.mjs` 真调 `apply()`。
- 0.1.6 恢复被自身 GC 清空：安全快照的 prune 删掉了预下载的 blob → 修复 + 反向验证的回归测试。
- 0.1.16 带上传的备份必崩：参数加错函数，且 47 个测试全绿也没拦住 → 补了"带上传备份"路径的测试。
- 测试夹具必须关 `autoRestartAfterRestore`：否则测试会真的重启并杀掉跑测试的 DSH。

**改代码前先想：这条改动有没有对应的测试？测试夹具会不会有副作用？**
