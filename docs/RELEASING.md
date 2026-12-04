# 发布流程

本插件当前版本 **0.1.0（未发布）**。npm 对**从未发布过的包**要求首次发布在交互式终端里完成（浏览器 / OTP 二次验证），
所以第一次由人来做；之后由 `.github/workflows/publish.yml` 在打 tag 时自动发布。

---

## 一、首次发布（人工，一次性）

### 0. 前置检查

```bash
cd D:/Program/DSH-Plugin-Class/dsh-cloud-recover
node --test "test/*.test.mjs"     # 全绿
npm pack --dry-run                # 看清将要发布的文件清单（当前 29 个文件、约 90 kB）
npm view dsh-cloud-recover        # 应 404 —— 名字没被占用
```

### 1. 登录 npm

```bash
npm login            # 浏览器授权 + OTP
npm whoami           # 应打印你的用户名
```

> 若 npm 账号还没开 2FA：先去 npmjs.com → Account → Enable 2FA。开着 2FA 的账号才被允许发布新包。

### 2. 建仓库并推上去

GitHub 上先建空仓库 `MCviseron/dsh-cloud-recover`（不要勾 README / .gitignore / license），然后：

```bash
cd D:/Program/DSH-Plugin-Class/dsh-cloud-recover
git init
git add -A
git status                    # 确认 node_modules / local / *.log 没被加入
git commit -m "feat: dsh-cloud-recover 0.1.0 — ~/.dsh 快照备份 + 加密异地上传 + 一键恢复"
git branch -M main
git remote add origin https://github.com/MCviseron/dsh-cloud-recover.git
git push -u origin main
```

### 3. 首次发布

```bash
npm publish --access public
```

- 包名就是 `dsh-cloud-recover`（无 scope），所以 `--access public` 其实可省，写上更明确。
- `prepublishOnly` 会自动再跑一遍测试；测试挂了就不会发出去。
- 成功后立刻验证：

```bash
npm view dsh-cloud-recover version dist.tarball
npm i -g dsh-cloud-recover@0.1.0 && dsh-cloud-recover list --data-dir ~/dsh-cloud-recover
```

### 4. 打首个 tag 并推送（让 CI 接管后续发布）

```bash
git tag v0.1.0
git push origin v0.1.0
```

> 推送 tag 会触发 Actions。因为 0.1.0 已经手工发过，这次工作流会以 `EPUBLISHCONFLICT` 失败——**这是预期的**，
> 属于"首发由人做"的一次性代价。也可以在打 tag 前把 workflow 的触发改成 `workflow_dispatch` 手动，避免这条红叉。

### 5. 发布后收尾

- 把 `CHANGELOG.md` 顶部标题从 `## [0.1.0] — 未发布（…）` 改成 `## [0.1.0] — YYYY-MM-DD`。
- 在 GitHub 上为该 tag 建 Release，正文粘 CHANGELOG 的 0.1.0 段。

---

## 二、配置自动发布（一次性）

用 **npm Trusted Publishing（OIDC）**：不放任何长期 Token 到仓库，发布凭据由 GitHub 的 OIDC 临时换取，
provenance 也会自动生成。

### 1. 在 npm 上建立信任连接

npmjs.com → 你的包 `dsh-cloud-recover` → Settings → **Trusted Publisher** → Publish a package：

| 字段 | 填什么 |
|---|---|
| Publisher | **GitHub Actions** |
| Label | 随意，例如 `dsh-cloud-recover OIDC` |
| Organization or user | `MCviseron` |
| Repository | `dsh-cloud-recover` |
| Workflow filename | **`publish.yml`**（只写文件名，必须是仓库里 `.github/workflows/` 下真实存在的那个） |
| Environment name | **留空**（除非你在 GitHub 里另建了 Environment，且 workflow 里声明 `environment:`） |
| Allowed actions | **必须勾 Allow npm publish**（只勾 dist-tag 不够；需要改 dist-tag 再勾 Allow npm dist-tag） |

⚠️ 这张表一旦保存**不能再改**：填错只能删掉重建。特别注意两点：

1. workflow 文件名与实际文件必须完全一致（是 `publish.yml`，不是 `publish.yaml`）；
2. **两个复选框的坑**：npm 写明 `npm stage publish is always allowed`，其它动作要单独勾。**不勾 `Allow npm publish` 时，CI 里的 `npm publish` 会被静默"暂存"——步骤是绿的，但版本没有进 registry**，需要在本地用 `npm stage approve` 带 2FA 批准（比直接发布麻烦得多）。
   工作流末尾有一道 `Verify the version really landed on npm` 检查，正是为了让这种静默成功变成明确失败。

### 2. 不需要配任何 Secret

`publish.yml` 里已经声明：

- `permissions.id-token: write` —— OIDC 换 npm 凭据用；
- **不**设 `registry-url` —— 它会在 `.npmrc` 写一行空的 `_authToken`，反而干扰 OIDC；registry 由仓库内的 `.npmrc` 固定为官方源；
- 发布前先 `npm install -g npm@^11.5.1` —— Trusted Publishing 需要 npm CLI ≥ 11.5.1，而 node 22 自带 10.x。

### 3.（可选）加一层人工闸门

如果想在发布前手动点一下批准：GitHub 仓库 → Settings → Environments → 新建 `npm-publish`（可加 required reviewers），
然后在这个 Trusted Publisher 的 **Environment name** 里填 `npm-publish`，并在 `publish.yml` 的 job 上加一行 `environment: npm-publish`。两处必须同时改。

### 备选：仍想用 Token

把上面的 Trusted Publisher 删掉（或不用它），改用 Granular Access Token（Packages 只勾 `dsh-cloud-recover`、勾 Bypass 2FA）存进 `NPM_TOKEN` Secret，
并在 `publish.yml` 的 publish 步骤加回 `env: NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`、`setup-node` 加回 `registry-url`。

---

## 三、CI 行为说明（两个工作流）

| 工作流 | 触发 | 做什么 |
|---|---|---|
| `.github/workflows/ci.yml` | 推 `main`、开 PR、手动 | node **22 与 24 双版本**跑：逐文件 `node --check` → `node --test` → `npm pack --dry-run` → **client 半身体检**（`scripts/check-client.mjs`：必须有 `__ModuleLoader__.load` 外壳、只允许 `require("react")`、不得创建 `<style>`、必须注册槽位） |
| `.github/workflows/publish.yml` | 推 `v*` tag、手动 | 同一套检查 + **tag 与 `package.json` version 一致性校验** → 查该版本是否已在 npm → 未发布才 `npm publish --provenance` |

两个关键设计：

1. **已发布的版本不会让 CI 变红。** 先用 `npm view <name>@<version>` 查重：已存在就输出一条 notice 并跳过发布（退出码 0）。因此"手工首发了 0.1.0，之后再补打 `v0.1.0` tag"是正常的，不会出红叉。
2. **认证用 OIDC，不依赖任何 Secret**：真要发布前会检查 `ACTIONS_ID_TOKEN_REQUEST_URL` 是否存在（缺了就说明 `permissions.id-token: write` 没生效），然后由 npm CLI 用 OIDC 换取短期发布凭据。
3. **失败了怎么查**：Actions → 对应 run → 展开失败的 step；跳过了发布会有一条 `::notice title=跳过发布::` 的标注。

## 四、日常发版（自动）

```bash
# 1. 改代码、补 CHANGELOG（把 "未发布" 段的内容写清）
# 2. 选版本号：依赖/兼容对齐 → patch；新功能 → minor；破坏性变更 → major
npm version patch          # 会同时改 package.json 并打 v0.1.1 tag
git push && git push --tags
```

推送 tag 后工作流会：装依赖 → 跑测试 → 校验 **tag 与 package.json version 一致** → `npm publish --provenance`。

版本号规则（与其它插件保持一致）：

- 兼容性/依赖对齐 → **patch**
- 新增功能、较大行为改进 → **minor**
- 破坏性变更 → **major**
- 打 tag 前必须：`package.json` 的 version 与 tag 完全一致、CHANGELOG 已记录、`node --test` 全绿。

---

## 五、出问题怎么办

| 现象 | 处理 |
|---|---|
| `E404` / `ENEEDAUTH` | 没登录或 Token 没配上；`npm whoami` 检查 |
| `EOTP` | Token 没勾 "Bypass 2FA" |
| `EPUBLISHCONFLICT` | 该版本已存在；**不要**重复 bump 硬凑，先确认是不是 tag 重复触发 |
| `403 Forbidden` | Token 没有这个包的写权限（Granular Token 要选对 package） |
| 工作流报 tag 与 version 不一致 | 用 `npm version` 打 tag，别手打 `git tag` |
| 发出去的版本有问题 | **72 小时内**可 `npm unpublish dsh-cloud-recover@x.y.z`；超时改用 `npm deprecate` 并发布修复版 |

> 记住一条：**已经发布过的版本号不能再发同一个**。修 bug 就 patch 一个新版本，别指望删了重发。
