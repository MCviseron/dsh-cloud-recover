/**
 * dsh-cloud-recover 的浏览器半边：侧栏「云端备份」按钮 + 一级页面。
 * 宿主 main 槽位与插件不在同一个样式作用域，所以全部内联样式 + 主题变量，不注入 <style>。
 * 契约唯一权威：docs/CONTRACT.md（§5 路由、§6 页面、§7 硬约束）。
 */
// __TESTABLE_START__ snapshotVisibleRows
/**
 * 快照列表折叠的纯展示逻辑：始终按时间倒序（最新在前）；
 * 收起时只取最新 COLLAPSED_LIMIT 条，展开时取全部。
 * 行数不足时按实际数量返回，不报错、不留空位。
 * 浏览器半边与 node 测试共用（测试从本文件的标记之间提取执行）。
 */
const COLLAPSED_LIMIT = 2
function snapshotVisibleRows(rows, expanded) {
  const list = Array.isArray(rows) ? rows.slice() : []
  list.sort(function (a, b) { return (b.createdAtMs || 0) - (a.createdAtMs || 0) })
  if (expanded) return list
  return list.slice(0, COLLAPSED_LIMIT)
}
// __TESTABLE_END__

window.__ModuleLoader__.load({
  id: "dsh-cloud-recover",
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" })

    const React = require("react")
    const h = React.createElement
    // Host 侧回环控制 API（CONTRACT §5，只监听 127.0.0.1）
    const PANEL = "http://127.0.0.1:39070"
    const LABEL = "云端备份"

    // 内容集开关：顺序与 lib/config.js 的 DEFAULT_CONFIG.scopes 一致
    const SCOPES = [
      ["sessions", "会话全文（sessions/*.zstd）"],
      ["storages", "storages（workspace.json / schedule.json / 缓存）"],
      ["profilesConfig", "Profile 配置（package.json / cordis.patch.yml / lock）"],
      ["rootFiles", "~/.dsh 根级小文件"],
      ["credentials", ".credentials.yaml 凭据"],
      ["pluginData", "插件数据（*-plugin / task-board / 预设 / 用量）"],
      ["attachments", "attachments 附件（约 189MB）"],
      ["skins", "皮肤（约 314MB）"],
      ["nodeModules", "profiles node_modules（约 152MB，可 pnpm 重装）"],
      ["runtimes", "dsh-runtimes（约 89MB，可重下）"],
    ]

    const T = {
      page: { width: "100%", height: "100%", minHeight: 0, overflow: "auto", boxSizing: "border-box", padding: "24px clamp(16px,4vw,48px) 40px", color: "var(--dsw-alias-label-primary)", fontFamily: "var(--dsw-font-family, inherit)" },
      inner: { width: "100%", maxWidth: 860, margin: "0 auto", display: "grid", gap: 16 },
      section: { display: "grid", gap: 10, padding: "16px 18px", borderRadius: 14, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.08))" },
      sectionHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" },
      title: { fontSize: 14, fontWeight: 600, color: "var(--dsw-alias-label-primary)" },
      subTitle: { fontSize: 12.5, fontWeight: 600, color: "var(--dsw-alias-label-secondary)" },
      hint: { fontSize: 12, lineHeight: 1.7, color: "var(--dsw-alias-label-tertiary)" },
      kpiRow: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 },
      kpi: { display: "grid", gap: 4, padding: "12px 14px", borderRadius: 12, border: "1px solid var(--dsw-alias-border-l2)" },
      kpiLabel: { fontSize: 12, color: "var(--dsw-alias-label-tertiary)" },
      kpiValue: { fontSize: 15, fontWeight: 600, color: "var(--dsw-alias-label-primary)", fontVariantNumeric: "tabular-nums" },
      barTrack: { height: 8, borderRadius: 999, background: "var(--dsw-alias-border-l2)", overflow: "hidden" },
      barFill: { height: "100%", borderRadius: 999, background: "var(--dsw-alias-state-business-primary, #2f6bff)" },
      row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "8px 0", borderTop: "1px solid var(--dsw-alias-border-l2)" },
      groups: { display: "grid", gap: 14 },
      group: { display: "grid", gap: 2, padding: "10px 12px", borderRadius: 12, border: "1px solid var(--dsw-alias-border-l2)" },
      groupHead: { fontSize: 12.5, fontWeight: 600, color: "var(--dsw-alias-label-primary)", paddingBottom: 4 },
      scopeGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 8, paddingTop: 6 },
      scopeItem: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, minWidth: 0 },
      // 底悬浮保存条：跟随主题的表面色，圆角 + 描边 + 阴影看着像工具条
      stickyBar: { position: "sticky", zIndex: 6, display: "grid", gap: 10, padding: "10px 12px", borderRadius: 12,
        background: "color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 96%, transparent)",
        backdropFilter: "blur(14px) saturate(140%)", WebkitBackdropFilter: "blur(14px) saturate(140%)",
        border: "1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12))", boxShadow: "0 6px 18px rgba(0,0,0,0.10)" },
      stickyBottom: { bottom: 0, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" },
      // 去掉外层上下内边距，悬浮条才能贴到视口边缘，不留一条会透出内容的缝
      pageTight: { paddingTop: 0, paddingBottom: 0 },
      warnNote: { display: "grid", gap: 6, padding: "10px 12px", borderRadius: 10, fontSize: 12, lineHeight: 1.7,
        border: "1px solid var(--dsw-alias-state-warning-primary, #bf8700)",
        color: "var(--dsw-alias-state-warning-primary, #bf8700)" },
      guardAlert: { display: "grid", gap: 6, padding: "12px 14px", borderRadius: 12,
        border: "1px solid var(--dsw-alias-state-warning-primary, #bf8700)",
        background: "color-mix(in srgb, var(--dsw-alias-state-warning-primary, #bf8700) 8%, transparent)" },
      guardTitle: { fontSize: 13, fontWeight: 600, color: "var(--dsw-alias-state-warning-primary, #bf8700)" },
      guardItem: { fontSize: 12, lineHeight: 1.6, color: "var(--dsw-alias-label-secondary)" },
      targetCard: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", padding: "10px 12px", borderRadius: 12, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2, transparent)" },
      badLine: { fontSize: 12, lineHeight: 1.7, color: "var(--dsw-alias-state-error-primary, #d84a4a)" },
      warnLine: { fontSize: 12, lineHeight: 1.7, color: "var(--dsw-alias-state-warning-primary, #bf8700)" },
      labelBox: { display: "grid", gap: 2, minWidth: 0 },
      control: { display: "flex", alignItems: "center", gap: 8, flex: "0 0 auto", flexWrap: "wrap", justifyContent: "flex-end" },
      input: { padding: "6px 8px", borderRadius: 8, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2, transparent)", color: "var(--dsw-alias-label-primary)", font: "inherit", fontSize: 12, minWidth: 0, width: 190 },
      inputNarrow: { padding: "6px 8px", borderRadius: 8, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2, transparent)", color: "var(--dsw-alias-label-primary)", font: "inherit", fontSize: 12, width: 92 },
      btnPrimary: { padding: "7px 14px", borderRadius: 8, border: "1px solid var(--dsw-alias-label-primary)", background: "var(--dsw-alias-label-primary)", color: "var(--dsw-alias-bg-layer-3, #1b1d23)", font: "inherit", fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" },
      btnDanger: { padding: "7px 14px", borderRadius: 8, border: "1px solid var(--dsw-alias-state-error-primary, #d84a4a)", background: "transparent", color: "var(--dsw-alias-state-error-primary, #d84a4a)", font: "inherit", fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" },
      btn: { padding: "6px 12px", borderRadius: 8, border: "1px solid var(--dsw-alias-border-l2)", background: "transparent", color: "var(--dsw-alias-label-secondary)", font: "inherit", fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" },
      off: { opacity: 0.45, cursor: "not-allowed" },
      acts: { display: "flex", gap: 6, justifyContent: "flex-end", flexWrap: "wrap" },
      tableWrap: { overflowX: "auto" },
      table: { width: "100%", borderCollapse: "collapse", fontSize: 12 },
      th: { textAlign: "left", padding: "6px 8px", color: "var(--dsw-alias-label-tertiary)", fontWeight: 500, whiteSpace: "nowrap", borderBottom: "1px solid var(--dsw-alias-border-l2)" },
      td: { padding: "6px 8px", color: "var(--dsw-alias-label-secondary)", whiteSpace: "nowrap", borderBottom: "1px solid var(--dsw-alias-border-l2)", fontVariantNumeric: "tabular-nums" },
      logBox: { maxHeight: 220, overflowY: "auto", margin: 0, padding: "10px 12px", borderRadius: 10, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-base, transparent)", color: "var(--dsw-alias-label-secondary)", fontSize: 11.5, lineHeight: 1.6, fontFamily: "var(--dsw-font-mono, ui-monospace, monospace)", whiteSpace: "pre-wrap" },
      error: { display: "grid", gap: 4, padding: "10px 12px", borderRadius: 10, border: "1px solid var(--dsw-alias-state-error-primary, #d84a4a)", color: "var(--dsw-alias-state-error-primary, #d84a4a)", fontSize: 12, lineHeight: 1.6 },
      okBox: { padding: "8px 12px", borderRadius: 10, border: "1px solid var(--dsw-alias-border-l2)", color: "var(--dsw-alias-label-secondary)", fontSize: 12, lineHeight: 1.6, fontVariantNumeric: "tabular-nums" },
      scrim: { position: "fixed", inset: 0, display: "grid", placeItems: "center", padding: 24, background: "color-mix(in srgb, var(--dsw-alias-bg-base, #14161c) 72%, transparent)", zIndex: 40 },
      modal: { display: "grid", gap: 12, width: "100%", maxWidth: 420, padding: "18px 20px", borderRadius: 14, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, transparent))", boxShadow: "0 16px 40px rgba(0,0,0,0.28)" },
      mono: { fontFamily: "var(--dsw-font-mono, ui-monospace, monospace)", fontSize: 11.5, color: "var(--dsw-alias-label-tertiary)", wordBreak: "break-all" },
    }

    function Toggle(props) {
      return h("button", {
        type: "button", role: "switch", "aria-checked": props.checked ? "true" : "false", "aria-label": props.label || "",
        disabled: props.disabled,
        onClick: function () { props.onChange(!props.checked) },
        style: {
          position: "relative", width: 38, height: 22, borderRadius: 999, padding: 0, boxSizing: "border-box", flex: "0 0 auto",
          border: "1px solid var(--dsw-alias-border-l2)", cursor: props.disabled ? "default" : "pointer",
          background: props.checked ? "var(--dsw-alias-state-business-primary, #2f6bff)" : "transparent",
          opacity: props.disabled ? 0.5 : 1,
        },
      }, h("span", {
        style: {
          position: "absolute", top: 3, left: props.checked ? 19 : 3, width: 14, height: 14, display: "inline-block",
          borderRadius: 999, background: "var(--dsw-alias-switch-thumb, #ffffff)", transition: "left 120ms ease",
        },
      }))
    }

    function pad2(value) {
      return value < 10 ? "0" + value : String(value)
    }

    /** 时间统一显示到分钟（CONTRACT §6）。 */
    function timeText(value) {
      const ms = typeof value === "number" ? value : Date.parse(String(value || ""))
      if (!ms || !isFinite(ms)) return "—"
      const at = new Date(ms)
      return at.getFullYear() + "-" + pad2(at.getMonth() + 1) + "-" + pad2(at.getDate()) + " " + pad2(at.getHours()) + ":" + pad2(at.getMinutes())
    }

    function num(value) {
      return Number(value || 0).toLocaleString("zh-CN")
    }

    function sizeText(bytes) {
      const total = Number(bytes || 0)
      if (total < 1024) return num(total) + " B"
      const kb = total / 1024
      if (kb < 1024) return kb.toFixed(1) + " KB"
      const mb = kb / 1024
      if (mb < 1024) return mb.toFixed(1) + " MB"
      return (mb / 1024).toFixed(2) + " GB"
    }

    /** 任务状态文案：cancelled 不能再显示成"运行中"。 */
    function jobStateText(state) {
      if (state === "running") return "运行中"
      if (state === "done") return "已完成"
      if (state === "failed") return "失败"
      if (state === "cancelled") return "已中止"
      return state ? String(state) : "无"
    }

    /** 临时缓存 TTL 单位是小时；旧宿主只有 ttlMinutes 时四舍五入到小时（最小 1），两者都缺失返回 null。 */
    function cacheTtlHours(cache) {
      if (!cache) return null
      if (typeof cache.ttlHours === "number" && isFinite(cache.ttlHours)) return Math.max(1, Math.round(cache.ttlHours))
      if (typeof cache.ttlMinutes === "number" && isFinite(cache.ttlMinutes)) return Math.max(1, Math.round(cache.ttlMinutes / 60))
      return null
    }

    /** 只接受 1–720 的整数；其它返回 null（不发给后端）。 */
    function validTtlHours(value) {
      const hours = Number(value)
      if (!isFinite(hours) || Math.round(hours) !== hours || hours < 1 || hours > 720) return null
      return hours
    }

    /** 输入框初值：配置字段 → status.config 字段 → status.cache 生效值 → 1。 */
    function seedBlobTtl(configRaw, info) {
      const fromConfig = validTtlHours(configRaw && configRaw.blobCacheTtlHours)
      if (fromConfig !== null) return fromConfig
      const fromStatus = validTtlHours(info && info.config && info.config.blobCacheTtlHours)
      if (fromStatus !== null) return fromStatus
      const fromCache = cacheTtlHours(info && info.cache)
      return fromCache === null ? 1 : fromCache
    }

    // 恢复目标跨页面存活：只记目标本身，绝不记 acked / phrase
    const TARGET_KEY = "dsh-cloud-recover:restore-target"
    const TARGET_TTL_MS = 7 * 24 * 60 * 60 * 1000

    function readSavedTarget() {
      try {
        const raw = window.localStorage.getItem(TARGET_KEY)
        if (!raw) return null
        const saved = JSON.parse(raw)
        if (!saved || typeof saved.id !== "string" || !saved.id) return null
        return saved
      } catch (error) {
        return null
      }
    }

    function writeSavedTarget(target) {
      try {
        window.localStorage.setItem(TARGET_KEY, JSON.stringify({
          id: target.id,
          where: target.where,
          kind: target.kind,
          createdAtMs: target.createdAtMs,
          bytes: target.bytes,
          savedAt: Date.now(),
        }))
      } catch (error) {
        // 隐私模式 / 配额异常：退化成不记忆，不影响页面
      }
    }

    function clearSavedTarget() {
      try {
        window.localStorage.removeItem(TARGET_KEY)
      } catch (error) {
        // 同上
      }
    }

    /** 只接受仍存在于快照列表、且不超过 7 天的记录；否则静默清键，避免幽灵目标。 */
    function restoreSavedTarget(saved, list) {
      if (!saved) return null
      const local = (list && list.local) || []
      const cloud = (list && list.cloud) || []
      const inLocal = local.some(function (item) { return item.id === saved.id })
      const inCloud = cloud.some(function (item) { return item.id === saved.id })
      const fresh = typeof saved.savedAt === "number" && Date.now() - saved.savedAt <= TARGET_TTL_MS
      if ((!inLocal && !inCloud) || !fresh) {
        clearSavedTarget()
        return null
      }
      const where = saved.where === "cloud" ? (inCloud ? "cloud" : "local") : (inLocal ? "local" : "cloud")
      return { id: saved.id, where: where, kind: saved.kind, createdAtMs: saved.createdAtMs, bytes: saved.bytes }
    }

    function kindText(kind) {
      return kind === "manual" ? "手动" : "自动"
    }

    function whereText(where) {
      if (where === "both") return "本地 + 云端"
      return where === "cloud" ? "云端" : "本地"
    }

    /** fetch 的 TypeError 是"连不上"，其余是后端给出的可读原因。 */
    function errorText(error) {
      if (!error) return ""
      if (error.name === "AbortError") return ""
      if (error instanceof TypeError) return "无法连接后端 " + PANEL + "（确认 dsh-cloud-recover 插件已启用）。"
      return error.message || String(error)
    }

    function cloneConfig(source, info) {
      const base = source || {}
      return {
        enabled: base.enabled !== false,
        scheduleEnabled: base.scheduleEnabled !== false,
        catchUp: base.catchUp !== false,
        uploadEnabled: base.uploadEnabled !== false,
        // 默认关闭：只有显式 true 才算开（写成 !== false 会在每次保存时把它打开）
        emergencyGuard: base.emergencyGuard === true,
        // 这三个默认开（与 Host 的 config.js 默认值一致）
        preRestoreSnapshot: base.preRestoreSnapshot !== false,
        restorePruneExtraneous: base.restorePruneExtraneous !== false,
        autoRestartAfterRestore: base.autoRestartAfterRestore !== false,
        backupTime: String(base.backupTime || "22:00"),
        localRetention: Number(base.localRetention || 0),
        blobCacheTtlHours: seedBlobTtl(base, info),
        scopes: Object.assign({}, base.scopes),
        remote: Object.assign({ authMode: "key" }, base.remote),
        encryption: Object.assign({}, base.encryption),
      }
    }

    /** PUT /config 的部分配置：只发已知字段，脱敏布尔位不回收。 */
    function buildPayload(source) {
      const draft = source || {}
      const remote = draft.remote || {}
      const encryption = draft.encryption || {}
      const scopes = {}
      SCOPES.forEach(function (entry) {
        scopes[entry[0]] = !!(draft.scopes && draft.scopes[entry[0]])
      })
      const remoteOut = {
        host: String(remote.host || ""),
        port: Number(remote.port) || 22,
        user: String(remote.user || "root"),
        authMode: remote.authMode === "password" ? "password" : "key",
        keyPath: String(remote.keyPath || ""),
        password: String(remote.password || ""),
        root: String(remote.root || "dsh-backups"),
      }
      const encryptionOut = {
        enabled: encryption.enabled !== false,
        passphrase: String(encryption.passphrase || ""),
        passphraseEnv: String(encryption.passphraseEnv || ""),
      }
      // 空口令一律 omit：PUT 与 POST /remote/test 都按"未被用户填写 = 保持不变"处理。
      // keyPath 例外——空串本身就是"用插件自生成密钥"。
      if (!remoteOut.password) delete remoteOut.password
      if (!encryptionOut.passphrase) delete encryptionOut.passphrase
      const payloadOut = {
        enabled: draft.enabled !== false,
        scheduleEnabled: draft.scheduleEnabled !== false,
        catchUp: draft.catchUp !== false,
        uploadEnabled: draft.uploadEnabled !== false,
        emergencyGuard: draft.emergencyGuard === true,
        preRestoreSnapshot: draft.preRestoreSnapshot !== false,
        restorePruneExtraneous: draft.restorePruneExtraneous !== false,
        autoRestartAfterRestore: draft.autoRestartAfterRestore !== false,
        backupTime: String(draft.backupTime || "22:00"),
        localRetention: Number(draft.localRetention) || 0,
        scopes: scopes,
        remote: remoteOut,
        encryption: encryptionOut,
      }
      // 非法小时数不发送，交给保存前的就地校验报错
      const ttlHours = validTtlHours(draft.blobCacheTtlHours)
      if (ttlHours !== null) payloadOut.blobCacheTtlHours = ttlHours
      return payloadOut
    }

    /** 按 buildPayload 的归一化形状数出改了哪些字段，供「有 N 项未保存」。 */
    function countDirty(saved, current) {
      const left = buildPayload(saved)
      const right = buildPayload(current)
      let count = 0
      function walk(a, b) {
        const source = a || {}
        const target = b || {}
        const keys = Object.keys(source)
        Object.keys(target).forEach(function (key) {
          if (keys.indexOf(key) < 0) keys.push(key)
        })
        keys.forEach(function (key) {
          const one = source[key]
          const two = target[key]
          if (one && typeof one === "object") walk(one, two)
          else if (two && typeof two === "object") walk(one, two)
          else if (key in source && key in target && one === two) return
          else if (one !== two) count += 1
        })
      }
      walk(left, right)
      return count
    }

    /** 远端状态行：未配置 / 未填密码 / 正常 用中性文字，不可达才标红。 */
    function describeRemote(host, passwordMissing, remote) {
      if (!host) return { bad: false, text: "未配置远端主机：填好 host 与认证方式后再点「测试连接」。" }
      if (passwordMissing) return { bad: false, text: "口令尚未填写：保存会沿用已保存的口令，填好后点「测试连接」验证。" }
      if (remote.reachable) {
        const free = remote.freeBytes === null || remote.freeBytes === undefined ? "" : " · 可用 " + sizeText(remote.freeBytes)
        return { bad: false, text: "远端状态正常 · 远端根 " + String(remote.remoteRoot || "—") + free }
      }
      return { bad: true, text: "远端不可达：" + String(remote.error || "未返回原因") }
    }

    /** 回环 API 客户端：token 非空才带 x-recover-token，卸载时能 abort 全部 in-flight 请求。 */
    function createApi(token) {
      const inflight = new Set()
      const api = {}
      api.call = async function (path, options) {
        const request = options || {}
        const controller = new AbortController()
        inflight.add(controller)
        const headers = { "content-type": "application/json" }
        if (token) headers["x-recover-token"] = token
        const init = { method: request.method || "GET", headers: headers, signal: controller.signal }
        if (request.body !== undefined) init.body = JSON.stringify(request.body)
        try {
          const response = await fetch(PANEL + path, init)
          const payload = await response.json().catch(function () { return null })
          if (!response.ok || !payload || payload.ok === false) {
            const failure = new Error((payload && payload.error) || ("后端返回 HTTP " + response.status))
            failure.code = (payload && payload.code) || ""
            failure.status = response.status
            failure.payload = payload
            throw failure
          }
          return payload
        } finally {
          inflight.delete(controller)
        }
      }
      api.abort = function () {
        inflight.forEach(function (controller) { controller.abort() })
        inflight.clear()
      }
      return api
    }

    // apply() 在页面渲染前赋值一次；未赋值时 token 为空（不发 x-recover-token）
    let API = createApi("")

    function CloudRecoverPage() {
      const api = API
      const [status, setStatus] = React.useState(null)
      const [snapshots, setSnapshots] = React.useState(null)
    // 快照列表折叠：本地与云端各自记住展开/收起，默认都收起
    const [listExpanded, setListExpanded] = React.useState({ local: false, cloud: false })
      const [draft, setDraft] = React.useState(null)
      const [job, setJob] = React.useState(null)
      const [logs, setLogs] = React.useState([])
      const [logPaused, setLogPaused] = React.useState(false)
      // error 只承载「后端读取失败」（顶部横幅）；动作结果走 per-scope flash
      const [error, setError] = React.useState("")
      const [flash, setFlash] = React.useState(null)
      const [baseline, setBaseline] = React.useState(null)
      const [testResult, setTestResult] = React.useState(null)
      const [logNote, setLogNote] = React.useState("")
      const [busy, setBusy] = React.useState("")
      const [target, setTarget] = React.useState(null)
      const [acked, setAcked] = React.useState(false)
      const [phrase, setPhrase] = React.useState("")
      const [asking, setAsking] = React.useState(false)
      const [dirInput, setDirInput] = React.useState("")
      const [moveResult, setMoveResult] = React.useState(null)
      const [dismissedGuard, setDismissedGuard] = React.useState("")
      const [jobNote, setJobNote] = React.useState(null)
      const [ttlNote, setTtlNote] = React.useState("")
      // apply 完成后的结果卡（写入数 / 会话在写 / 回收目录 / 自动重启）
      const [restoreResult, setRestoreResult] = React.useState(null)
      const [restartNote, setRestartNote] = React.useState(null)
      // 云端保留策略（独立于 PUT /config）
      const [policyInfo, setPolicyInfo] = React.useState(null)
      const [policyRetention, setPolicyRetention] = React.useState("")
      const [policyGrace, setPolicyGrace] = React.useState("")
      const [policyNote, setPolicyNote] = React.useState(null)
      const logRef = React.useRef(null)
      // 校验任务结束后要落哪条 flash：{ scope, quick }
      const pendingCheck = React.useRef(null)
      // 目标只从本地存储水合一次，之后的刷新不再覆盖用户当前选择
      const hydrated = React.useRef(false)

      // 顶部横幅唯一的写入点：读取成功清空，读取失败写可读原因
      function readBanner(failure) {
        setError(failure ? errorText(failure) : "")
      }

      const loadState = React.useCallback(async function () {
        try {
          const pair = await Promise.all([api.call("/status"), api.call("/snapshots")])
          setStatus(pair[0])
          setSnapshots({ local: pair[1].local || [], cloud: pair[1].cloud || [], cloudError: pair[1].cloudError || "" })
          setJob((pair[0].runtime && pair[0].runtime.job) || null)
          if (!hydrated.current) {
            hydrated.current = true
            const saved = restoreSavedTarget(readSavedTarget(), pair[1])
            if (saved) setTarget(saved)
          }
          readBanner(null)
          return pair[0]
        } catch (failure) {
          readBanner(failure)
          return null
        }
      }, [api])

      const loadConfig = React.useCallback(async function (knownStatus) {
        const info = knownStatus || null
        try {
          const data = await api.call("/config")
          setDraft(cloneConfig(data.config, info))
          setBaseline(cloneConfig(data.config, info))
          readBanner(null)
        } catch (failure) {
          readBanner(failure)
        }
      }, [api])

      const loadPolicy = React.useCallback(async function () {
        try {
          hydratePolicy(await api.call("/policy"))
        } catch (failure) {
          const text = errorText(failure)
          setPolicyInfo({ source: "unreachable", error: text, version: 0, cloudRetention: null, graceMinutes: null, localFallback: 0 })
          setPolicyNote({ kind: "error", text: "云端策略读取失败：" + text })
        }
      }, [api])

      // 页面挂载：/status /snapshots /config /policy 各一次；卸载清定时器 + abort in-flight
      React.useEffect(function () {
        void (async function () {
          // 首屏并行：/policy 不依赖 /status，一起发可以把它从串行等待里摘出来；
          // /config 需要 status 做种子（TTL 等字段的初值），所以仍等 loadState。
          const [info] = await Promise.all([loadState(), loadPolicy()])
          await loadConfig(info)
        })()
        return function () { api.abort() }
      }, [api, loadState, loadConfig, loadPolicy])

      const jobRunning = !!(job && job.state === "running")

      // 任务运行中：GET /job 每 1s
      React.useEffect(function () {
        if (!jobRunning) return undefined
        let stop = false
        const timer = setInterval(async function () {
          try {
            const data = await api.call("/job")
            if (stop) return
            const next = data.job || null
            setJob(next)
            if (!next || next.state !== "running") {
              reportCheck(next)
              noticeRestoreResult(next)
              if (next && next.type === "upload") {
                if (next.state === "done") say("list", "ok", "补传完成：" + (next.result && next.result.snapshot ? next.result.snapshot.id : "") + "（新传 " + num(next.result && next.result.upload ? next.result.upload.uploaded : 0) + " 个 blob）。")
                else if (next.state === "failed") say("list", "error", "补传失败：" + (next.error || "未知错误"))
              }
              void loadState()
            }
          } catch (failure) {
            const text = errorText(failure)
            if (!stop && text) setFlash({ scope: "overview", kind: "error", text: text })
          }
        }, 1000)
        return function () { stop = true; clearInterval(timer) }
      }, [jobRunning, api, loadState])

      // 日志尾巴：GET /logs?lines=120，可暂停
      React.useEffect(function () {
        if (logPaused) return undefined
        let stop = false
        const tick = async function () {
          try {
            const data = await api.call("/logs?lines=120")
            if (stop) return
            setLogs(Array.isArray(data.lines) ? data.lines : [])
            setLogNote("")
          } catch (failure) {
            const text = errorText(failure)
            if (!stop && text) setLogNote(text)
          }
        }
        void tick()
        const timer = setInterval(tick, 3000)
        return function () { stop = true; clearInterval(timer) }
      }, [logPaused, api])

      React.useEffect(function () {
        const node = logRef.current
        if (node && !logPaused) node.scrollTop = node.scrollHeight
      }, [logs, logPaused])

      function patch(key, value) {
        setDraft(function (prev) { return Object.assign({}, prev, { [key]: value }) })
      }

      function patchRemote(key, value) {
        setDraft(function (prev) { return Object.assign({}, prev, { remote: Object.assign({}, prev.remote, { [key]: value }) }) })
      }

      function patchEncryption(key, value) {
        setDraft(function (prev) { return Object.assign({}, prev, { encryption: Object.assign({}, prev.encryption, { [key]: value }) }) })
      }

      function patchScope(key, value) {
        setDraft(function (prev) { return Object.assign({}, prev, { scopes: Object.assign({}, prev.scopes, { [key]: value }) }) })
      }

      /** 动作结果只落在触发它的分区：闪一下，不进顶部横幅。 */
      function say(scope, kind, text) {
        setFlash({ scope: scope, kind: kind, text: text })
      }

      function flashFor(scope) {
        if (!flash || flash.scope !== scope) return null
        return h("div", { style: flash.kind === "ok" ? T.okBox : T.error }, flash.text)
      }

      async function guard(label, scope, work) {
        setBusy(label)
        setFlash(null)
        try {
          await work()
        } catch (failure) {
          const text = errorText(failure)
          if (text) setFlash({ scope: scope, kind: "error", text: text })
        } finally {
          setBusy("")
        }
      }

      function startBackup() {
        void guard("backup", "overview", async function () {
          const data = await api.call("/backup", { method: "POST", body: { kind: "manual" } })
          setJob({ id: data.jobId, type: "backup", state: "running", phase: "scan", percent: 0, message: "已提交" })
          say("overview", "ok", "已开始手动备份（" + data.jobId + "），进度见上方概览。")
        })
      }

      /** 中止运行中的任务：POST /job/cancel，结果就地在概览的任务行下方。 */
      function cancelJob() {
        if (!(job && job.state === "running")) return
        if (!window.confirm("中止后已完成的 blob 会保留，之后可以重新发起；正在传输的连接会被断开。")) return
        setBusy("cancel")
        setJobNote(null)
        void (async function () {
          try {
            const data = await api.call("/job/cancel", { method: "POST" })
            setJob(data.job || null)
            setJobNote({ kind: "ok", text: "任务已中止" })
            await loadState()
          } catch (failure) {
            const text = errorText(failure)
            if (text) setJobNote({ kind: "error", text: text })
          } finally {
            setBusy("")
          }
        })()
      }

      /** quick=true → 只核对 blob 存在性（verify:false）；false → 后端默认的完整校验（下载 + 解密 + 哈希比对）。 */
      function startRestore(item, where, quick) {
        const scope = quick ? "list" : "restore"
        const body = quick
          ? { id: item.id, where: where, mode: "dry-run", verify: false }
          : { id: item.id, where: where, mode: "dry-run" }
        void guard("restore:" + item.id, scope, async function () {
          const data = await api.call("/restore", { method: "POST", body: body })
          setJob({ id: data.jobId, type: "restore", state: "running", phase: "", percent: 0, message: "校验已提交" })
          pendingCheck.current = { scope: scope, quick: !!quick, jobId: data.jobId }
          say(scope, "ok", quick
            ? "快检已提交（" + data.jobId + "），正在核对 blob 是否存在。"
            : "完整校验已提交（" + data.jobId + "），正在逐 blob 下载解密并比对哈希。")
        })
      }

      /** 校验任务收尾：用 job.result 的 blobs/verified/missing 写一条落到发起分区的 flash。 */
      function reportCheck(finished) {
        const pending = pendingCheck.current
        if (!pending) return
        // 只认这次校验自己的任务（任务槽是单槽，超出即说明不是它）
        if (pending.jobId && finished && finished.id && finished.id !== pending.jobId) return
        pendingCheck.current = null
        if (!finished || finished.state === "failed") {
          say(pending.scope, "error", "校验失败：" + String((finished && finished.error) || "原因未记录"))
          return
        }
        const result = finished.result || {}
        const blobs = Number(result.blobs || 0)
        const verified = Number(result.verified || 0)
        const missing = Array.isArray(result.missing) ? result.missing : []
        if (missing.length > 0) {
          say(pending.scope, "error", (pending.quick ? "快检发现 " : "完整校验发现 ") + num(missing.length) + " 个 blob 缺失。")
          return
        }
        say(pending.scope, "ok", pending.quick
          ? "快检通过：" + num(verified) + "/" + num(blobs) + " 个 blob 齐全（只核对存在性，未下载内容）。（按桶批量核对；重启 DSH 后为秒级）"
          : "完整校验通过：" + num(verified) + "/" + num(blobs) + " 个 blob 逐 blob 哈希比对一致（下载 + 解密）。")
      }

      function pickTarget(item, where) {
        const picked = { id: item.id, where: where, kind: item.kind, createdAtMs: item.createdAtMs, bytes: item.totalBytes || item.bytes }
        setTarget(picked)
        writeSavedTarget(picked)
        say("list", "ok", "已选为恢复目标 " + item.id + "（" + whereText(where) + "），请在恢复区完成确认。")
      }

      /** apply 完成后把结果摊平成一张提示卡：写入数 / 会话在写 / 回收目录 / 安全快照 / 自动重启。 */
      function noticeRestoreResult(finished) {
        if (!finished || finished.type !== "restore" || finished.state !== "done") return
        const result = finished.result || {}
        if (typeof result.restored !== "number") return    // dry-run 校验结果不在这里展示
        setRestoreResult({
          files: Number(result.restored || 0),
          liveSessions: Number(result.liveSessions || 0),
          preRestoreSnapshot: String(result.preRestoreSnapshot || ""),
          extraneousMoved: Number(result.extraneousMoved || 0),
          extraneousTrash: String(result.extraneousTrash || ""),
          autoRestart: !!result.autoRestart,
          autoRestartError: String(result.autoRestartError || ""),
        })
        setRestartNote(null)
      }

      /** POST /system/restart：没识别到可执行文件时按钮已置灰，这里只做二次确认与就地结果。 */
      function restartDsh(scope) {
        if (!window.confirm("DSH 会在 2 秒后关闭并自动重新启动；未保存的会话输入可能丢失。")) return
        setBusy("restart")
        setRestartNote(null)
        void (async function () {
          try {
            const data = await api.call("/system/restart", { method: "POST", body: { delaySeconds: 2 } })
            setRestartNote({
              scope: scope,
              kind: "ok",
              text: "已安排重启，DSH 将在 2 秒后关闭并重新启动（日志：" + String(data.logPath || "—") + "）。页面随后会失联，这是正常的。",
            })
          } catch (failure) {
            const text = errorText(failure)
            const targetUnknown = failure && failure.code === "RESTART_TARGET_UNKNOWN"
            setRestartNote({
              scope: scope,
              kind: "error",
              text: targetUnknown ? "无法确定 DSH 可执行文件；请在设置里填写 restartExePath" : text,
            })
          } finally {
            setBusy("")
          }
        })()
      }

      /** 本地数据目录迁移：不是长任务，直接请求 + 就地结果，不进 /job 轮询。 */
      function migrateDataDir() {
        const next = String(dirInput || "").trim()
        setMoveResult(null)
        if (!next) {
          setMoveResult({ kind: "error", text: "先填一个绝对路径，例如 D:/dsh-cloud-recover。" })
          return
        }
        if (!window.confirm("会把当前快照库/密钥/日志复制到新目录，旧目录保留不删，迁移后需重启 DSH 生效")) return
        setBusy("datadir")
        void (async function () {
          try {
            const data = await api.call("/datadir", { method: "POST", body: { path: next } })
            setMoveResult({
              kind: "ok",
              text: "已迁移 " + sizeText(data.bytes) + " 到 " + String(data.to || next) + "。旧目录 " + String(data.from || paths.dataDir || "—")
                + " 已保留，确认无误后手动删除；重启 DSH 后生效。",
            })
            setDirInput("")
            await loadState()
          } catch (failure) {
            const text = errorText(failure)
            if (text) setMoveResult({ kind: "error", text: text })
          } finally {
            setBusy("")
          }
        })()
      }

      function clearTarget() {
        setTarget(null)
        setAcked(false)
        setPhrase("")
        clearSavedTarget()
      }

      // 补传：把"本地有、云端漏清单"的快照传上云（POST /upload，不新建快照）。
      function reupload(item) {
        void guard("upload:" + item.id, "list", async function () {
          await api.call("/upload", { method: "POST", body: { id: item.id } })
          say("list", "ok", "补传任务已启动：" + item.id + "（进度见概览，完成后列表自动刷新）。")
        })
      }

      function removeSnapshot(item, where) {
        if (!window.confirm("删除快照 " + item.id + "（" + whereText(where) + "）？该操作不可撤销。")) return
        void guard("delete:" + item.id, "list", async function () {
          const data = await api.call("/snapshots/delete", { method: "POST", body: { id: item.id, where: where } })
          const deleted = data.deleted || {}
          if (target && target.id === item.id) {
            clearSavedTarget()
            setTarget(null)
            setAcked(false)
            setPhrase("")
          }
          say("list", "ok", "已删除 " + item.id + "：本地 " + num(deleted.local) + " 项，云端 " + num(deleted.cloud) + " 项。")
          await loadState()
        })
      }

      function startApply() {
        if (!target || !acked || phrase !== "RESTORE") return
        setAsking(false)
        setRestoreResult(null)
        setRestartNote(null)
        void guard("apply", "restore", async function () {
          const data = await api.call("/restore", { method: "POST", body: { id: target.id, where: target.where, mode: "apply", confirm: "RESTORE" } })
          clearSavedTarget()
          setJob({ id: data.jobId, type: "restore", state: "running", phase: "safety", percent: 0, message: "apply 已提交" })
          say("restore", "ok", "恢复任务已提交（" + data.jobId + "）：先落 pre-restore 安全快照，再覆盖 ~/.dsh。")
        })
      }

      function saveSettings() {
        // 非法小时数就地报错，一个请求都不发
        if (validTtlHours(draft && draft.blobCacheTtlHours) === null) {
          setTtlNote("小时数必须是 1–720 的整数")
          return
        }
        setTtlNote("")
        void guard("save", "settings", async function () {
          const data = await api.call("/config", { method: "PUT", body: buildPayload(draft) })
          setDraft(cloneConfig(data.config, status))
          setBaseline(cloneConfig(data.config, status))
          say("settings", "ok", "设置已保存。")
          await loadState()
        })
      }

      function reloadConfig() {
        void guard("reload", "settings", async function () {
          const data = await api.call("/config")
          setDraft(cloneConfig(data.config, status))
          setBaseline(cloneConfig(data.config, status))
          setTtlNote("")
          await loadPolicy()
          say("settings", "ok", "已重新读取磁盘上的配置。")
        })
      }

      /** 云端策略读取结果直接落到输入框；不可达时按 source=unreachable 处理并禁用保存。 */
      function hydratePolicy(data) {
        setPolicyInfo(data)
        setPolicyRetention(String(data && data.cloudRetention !== undefined && data.cloudRetention !== null ? data.cloudRetention : ""))
        setPolicyGrace(String(data && data.graceMinutes !== undefined && data.graceMinutes !== null ? data.graceMinutes : ""))
      }

      function savePolicy() {
        const retention = Number(policyRetention)
        const grace = Number(policyGrace)
        if (Math.round(retention) !== retention || retention < 1 || retention > 365) {
          setPolicyNote({ kind: "error", text: "云端保留份数必须是 1–365 的整数" })
          return
        }
        if (Math.round(grace) !== grace || grace < 0 || grace > 1440) {
          setPolicyNote({ kind: "error", text: "宽限期必须是 0–1440 的整数" })
          return
        }
        if (!policyInfo || policyInfo.source === "unreachable") return
        setBusy("policy")
        setPolicyNote(null)
        void (async function () {
          try {
            const data = await api.call("/policy", {
              method: "PUT",
              body: { cloudRetention: retention, graceMinutes: grace, expectedVersion: Number(policyInfo.version) || 0 },
            })
            hydratePolicy(data)
            setPolicyNote({ kind: "ok", text: "云端策略已保存（版本 " + num(data.version) + "）。" })
          } catch (failure) {
            const current = failure && failure.payload && failure.payload.current
            if (failure && failure.code === "POLICY_CONFLICT") {
              // 不自动重试：把服务端现值刷回输入框，让用户看清再决定
              if (current) hydratePolicy(current)
              setPolicyNote({
                kind: "error",
                text: "另一台机器刚改过（现为 " + num(current && current.cloudRetention) + " 份），已刷新到最新值",
              })
              return
            }
            const text = errorText(failure)
            if (text) setPolicyNote({ kind: "error", text: text })
          } finally {
            setBusy("")
          }
        })()
      }

      // 测试连接的结果结构较富（延迟/远端根/可写/可用/SFTP），单独就地一条，不进顶部横幅
      function testRemote() {
        setBusy("test")
        setFlash(null)
        setTestResult(null)
        void (async function () {
          try {
            const data = await api.call("/remote/test", { method: "POST", body: { remote: buildPayload(draft).remote } })
            setTestResult({
              kind: "ok",
              text: "连接成功 · 延迟 " + num(data.latencyMs) + " ms · 远端根 " + String(data.remoteRoot || "—") + " · 可写 "
                + (data.writable ? "是" : "否") + " · 可用 " + sizeText(data.freeBytes) + " · SFTP " + String(data.sftpVersion || "—"),
            })
          } catch (failure) {
            const text = errorText(failure)
            if (text) setTestResult({ kind: "error", text: "连接失败：" + text })
          } finally {
            setBusy("")
          }
        })()
      }

      function rotateKey() {
        if (!window.confirm("轮换密钥后，旧公钥要从远端 authorized_keys 删除，否则下次上传会失败。继续？")) return
        void guard("rotate", "settings", async function () {
          const data = await api.call("/keypair/rotate", { method: "POST" })
          say("settings", "ok", "密钥已轮换，新指纹 " + String(data.fingerprint || "—") + "。")
          await loadState()
        })
      }

      const runtime = (status && status.runtime) || {}
      const remoteState = (status && status.remote) || {}
      const key = (status && status.key) || {}
      const localInfo = (status && status.local) || {}
      const paths = (status && status.paths) || {}
      // 契约 §5 用 runtime.lastLocal；宿主实现另给 local.last，两者都接受
      const last = runtime.lastLocal || localInfo.last || null
      const lastAutoAt = runtime.lastAutoAt || runtime.lastRunAt || null
      const enabled = busy === ""
      const applyReady = !!target && acked && phrase === "RESTORE" && enabled
      const localRows = (snapshots && snapshots.local) || []
      const cloudRows = (snapshots && snapshots.cloud) || []
      const cloudError = (snapshots && snapshots.cloudError) || ""
      const guardAlert = (status && status.guard) || null
      // 临时缓存占用：旧宿主没有这个字段时整行不渲染
      const cacheInfo = (status && status.cache) || null
      const cacheHours = cacheTtlHours(cacheInfo)
      // 重启目标：exePath 为空时按钮置灰
      const restartInfo = (status && status.restart) || null
      const canRestart = !!(restartInfo && restartInfo.exePath)
      const policyCanSave = !!policyInfo && policyInfo.source !== "unreachable"
      const policyStatus = (function () {
        if (!policyInfo) return { tone: "hint", text: "云端策略读取中…" }
        if (policyInfo.source === "policy") {
          const by = policyInfo.updatedBy && policyInfo.updatedBy.host ? String(policyInfo.updatedBy.host) : "未知主机"
          return { tone: "hint", text: "当前生效值来自云端（版本 " + num(policyInfo.version) + "，" + timeText(policyInfo.updatedAt) + " 由 " + by + " 修改）" }
        }
        if (policyInfo.source === "local") {
          return { tone: "warn", text: "云端还没有策略文件，当前按本机值 " + num(policyInfo.localFallback) + " 份执行；保存一次即可写入云端" }
        }
        return { tone: "warn", text: "云端策略不可达（" + String(policyInfo.error || "未返回原因") + "），本次不会做云端清理" }
      })()
      const dirtyCount = draft && baseline ? countDirty(baseline, draft) : 0
      const remoteHost = draft ? String(draft.remote.host || "") : ""
      const passwordMissing = !!(draft && draft.remote.authMode === "password" && !draft.remote.passwordSet && !String(draft.remote.password || ""))
      const remoteStatus = describeRemote(remoteHost, passwordMissing, remoteState)

      function field(title, hint, control) {
        return h("div", { key: title, style: T.row },
          h("div", { style: T.labelBox },
            h("span", { style: T.subTitle }, title),
            hint ? h("span", { style: T.hint }, hint) : null),
          h("div", { style: T.control }, control))
      }

      function textInput(value, onChange, placeholder, wide) {
        return h("input", {
          type: "text", value: String(value || ""), placeholder: placeholder || "",
          onChange: function (event) { onChange(event.target.value) },
          style: wide || T.input,
        })
      }

      function numberInput(value, onChange) {
        return h("input", {
          type: "number", min: 0, value: String(value === 0 || value ? value : ""),
          onChange: function (event) { onChange(Number(event.target.value) || 0) },
          style: T.inputNarrow,
        })
      }

      function actionButton(label, onClick, extra, blocked) {
        const off = !enabled || !!blocked
        return h("button", {
          type: "button", disabled: off,
          onClick: function () { if (!off) onClick() },
          style: Object.assign({}, extra || T.btn, off ? T.off : null),
        }, label)
      }

      function snapshotTable(where, rows, emptyText) {
        const heads = ["时间", "类型", "会话数", "工作区", "插件数", "任务数", "大小", "加密", "操作"]
        const expanded = !!(listExpanded && listExpanded[where])
        const visible = snapshotVisibleRows(rows, expanded)
        const toggle = rows.length > COLLAPSED_LIMIT
          ? h("div", { style: { display: "flex", justifyContent: "flex-end", marginTop: 6 } },
            h("button", {
              type: "button",
              style: Object.assign({}, T.btn, { fontSize: 12, padding: "2px 10px" }),
              onClick: function () {
                setListExpanded(function (prev) { return Object.assign({}, prev, { [where]: !expanded }) })
              },
            }, expanded ? "收起（只显示最新 " + COLLAPSED_LIMIT + " 条）" : "展开全部 " + rows.length + " 条"))
          : null
        return h("div", { style: T.tableWrap },
          h("table", { style: T.table },
            h("thead", null, h("tr", null, heads.map(function (text) { return h("th", { key: text, style: T.th }, text) }))),
            h("tbody", null, visible.length === 0
              ? h("tr", null, h("td", { style: Object.assign({}, T.td, { color: "var(--dsw-alias-label-tertiary)" }), colSpan: 9 }, emptyText))
              : visible.map(function (item) {
                return h("tr", { key: where + ":" + item.id },
                  h("td", { style: T.td }, timeText(item.createdAtMs || item.createdAt)),
                  h("td", { style: T.td }, kindText(item.kind)),
                  h("td", { style: T.td }, num(item.sessions)),
                  h("td", { style: T.td }, num(item.workspaces)),
                  h("td", { style: T.td }, num(item.plugins)),
                  h("td", { style: T.td }, num(item.tasks)),
                  h("td", { style: T.td },
                    h("div", { style: { display: "grid", gap: 2 } },
                      h("span", null, sizeText(item.totalBytes || item.bytes)),
                      item.skipped ? h("span", { style: T.hint }, "跳过 " + num(item.skipped) + " 个不可读") : null,
                      item.volatile ? h("span", { style: T.hint }, "读时变化 " + num(item.volatile)) : null)),
                  h("td", { style: T.td }, item.encrypted ? "已加密" : "明文"),
                  h("td", { style: T.td },
                    h("div", { style: T.acts },
                      actionButton("快检", function () { startRestore(item, where, true) }),
                      actionButton("选为恢复目标", function () { pickTarget(item, where) }),
                      where === "local" && !item.uploaded
                        ? actionButton(busy === "upload:" + item.id ? "补传中…" : "补传", function () { reupload(item) })
                        : null,
                      actionButton("删除", function () { removeSnapshot(item, where) }, T.btnDanger))))
              }))),
          toggle)
      }

      function settingsBody() {
        return h("div", { style: T.groups },
          h("div", { style: T.group },
            h("span", { style: T.groupHead }, "计划"),
            field("启用插件", "关掉后不调度、也不开回环 API", Toggle({ checked: draft.enabled, onChange: function (value) { patch("enabled", value) }, label: "启用插件" })),
            field("自动备份开关", "每日到点生成快照", Toggle({ checked: draft.scheduleEnabled, onChange: function (value) { patch("scheduleEnabled", value) }, label: "自动备份" })),
            field("自动备份时间", "本机时间 HH:MM", h("input", {
              type: "time", value: draft.backupTime, style: T.inputNarrow,
              onChange: function (event) { patch("backupTime", event.target.value) },
            })),
            field("错过补跑", "启动时若今天该跑还没跑，补一次", Toggle({ checked: draft.catchUp, onChange: function (value) { patch("catchUp", value) }, label: "补跑" })),
            field("上传云端", "生成快照后按此开关增量上传", Toggle({ checked: draft.uploadEnabled, onChange: function (value) { patch("uploadEnabled", value) }, label: "上传云端" })),
            field("本地保留条数", "超出后清理本地快照", numberInput(draft.localRetention, function (value) { patch("localRetention", value) })),
            h("span", { style: T.subTitle }, "内容集"),
            h("div", { style: T.scopeGrid }, SCOPES.map(function (entry) {
              return h("div", { key: entry[0], style: T.scopeItem },
                h("div", { style: T.labelBox },
                  h("span", { style: T.subTitle }, entry[0]),
                  h("span", { style: T.hint }, entry[1])),
                Toggle({
                  checked: !!(draft.scopes && draft.scopes[entry[0]]),
                  onChange: function (value) { patchScope(entry[0], value) },
                  label: entry[0],
                }))
            })),
            field("异常守护", "只告警、不改动数据；触发条件为会话数骤降 / 插件数骤降 / profile 清单消失；30 分钟内只报一次",
              Toggle({ checked: draft.emergencyGuard === true, onChange: function (value) { patch("emergencyGuard", value) }, label: "异常守护" }))),
          h("div", { style: T.group },
            h("span", { style: T.groupHead }, "存储"),
            h("div", { style: T.row },
              h("div", { style: T.labelBox },
                h("span", { style: T.subTitle }, "本地数据目录"),
                h("span", { style: T.hint }, "快照 / 密钥 / 日志存放处；配置与口令固定在 " + String(paths.configDir || "—") + "，迁移不影响它。")),
              h("div", { style: T.control },
                h("span", { style: T.mono }, String(paths.dataDir || "—")),
                h("input", {
                  type: "text", value: dirInput, placeholder: "新的绝对路径，例如 D:/dsh-cloud-recover", style: T.input,
                  onChange: function (event) { setDirInput(event.target.value) },
                }),
                actionButton(busy === "datadir" ? "迁移中…" : "迁移到该目录", migrateDataDir))),
            moveResult ? h("div", { style: moveResult.kind === "ok" ? T.okBox : T.error }, moveResult.text) : null,
            h("div", { style: T.row },
              h("div", { style: T.labelBox },
                h("span", { style: T.subTitle }, "临时缓存保留"),
                h("span", { style: T.hint }, "1–720 小时。计时从最后一次使用开始：校验或恢复读到某个 blob 会刷新它的计时，所以「校验完放两天再恢复」不会重下。")),
              h("div", { style: T.control },
                h("input", {
                  type: "number", min: 1, max: 720, step: 1, style: T.inputNarrow,
                  value: String(draft.blobCacheTtlHours === undefined || draft.blobCacheTtlHours === null ? "" : draft.blobCacheTtlHours),
                  onChange: function (event) {
                    const raw = event.target.value
                    patch("blobCacheTtlHours", raw === "" ? "" : Number(raw))
                    setTtlNote("")
                  },
                }),
                h("span", { style: T.hint }, "小时"))),
            ttlNote ? h("div", { style: T.error }, ttlNote) : null,
            cacheInfo
              ? h("div", { style: T.row },
                h("div", { style: T.labelBox },
                  h("span", { style: T.subTitle }, "临时缓存"),
                  h("span", { style: T.hint }, "为校验/恢复临时下载、且没有任何本地快照引用的 blob；最后一次使用后"
                    + (cacheHours === null ? "闲置一段时间后自动清理" : "闲置 " + num(cacheHours) + " 小时后自动清理")
                    + "（只清缓存，不删本地与云端归档）"
                    + (cacheInfo.lastSweepAt ? "（上次清理 " + timeText(cacheInfo.lastSweepAt) + "）" : ""))),
                h("span", { style: T.mono }, Number(cacheInfo.temporaryBlobs || 0) === 0 ? "无" : num(cacheInfo.temporaryBlobs) + " 个 · " + sizeText(cacheInfo.temporaryBytes)))
              : null,
            restartInfo
              ? h("div", { style: T.row },
                h("div", { style: T.labelBox },
                  h("span", { style: T.subTitle }, "重启目标"),
                  h("span", { style: T.hint }, "来源 " + String(restartInfo.source || "—"))),
                h("span", { style: T.mono }, String(restartInfo.exePath || "未识别可执行文件")))
              : null,
            h("div", { style: T.row },
              h("div", { style: T.labelBox },
                h("span", { style: T.subTitle }, "云端保留份数"),
                h("span", { style: T.hint }, "以云端 policy.json 为准，所有连同一台服务器的机器共用这个值。范围 1–365。")),
              h("div", { style: T.control },
                h("input", {
                  type: "number", min: 1, max: 365, step: 1, style: T.inputNarrow, value: policyRetention,
                  onChange: function (event) { setPolicyRetention(event.target.value); setPolicyNote(null) },
                }),
                h("span", { style: T.hint }, "份"))),
            h("div", { style: T.row },
              h("div", { style: T.labelBox },
                h("span", { style: T.subTitle }, "宽限期"),
                h("span", { style: T.hint }, "比这更「新」的快照不会被自动清理，避免刚上传就被别的机器按旧值删掉。范围 0–1440。")),
              h("div", { style: T.control },
                h("input", {
                  type: "number", min: 0, max: 1440, step: 1, style: T.inputNarrow, value: policyGrace,
                  onChange: function (event) { setPolicyGrace(event.target.value); setPolicyNote(null) },
                }),
                h("span", { style: T.hint }, "分钟"))),
            h("span", { style: policyStatus.tone === "warn" ? T.warnLine : T.hint }, policyStatus.text),
            h("div", { style: T.acts },
              actionButton(busy === "policy" ? "保存中…" : "保存云端策略", savePolicy, T.btnPrimary, !policyCanSave),
              policyCanSave ? null : h("span", { style: T.hint }, "云端策略不可达，暂不能保存")),
            policyNote ? h("div", { style: policyNote.kind === "ok" ? T.okBox : T.error }, policyNote.text) : null),
          h("div", { style: T.group },
            h("span", { style: T.groupHead }, "恢复"),
            field("恢复前落安全快照", "开=每次 apply 前先做一份 pre-restore 本地快照，可回滚；关=跳过（省掉全量扫描那几十秒，但恢复后没有现成回滚点）",
              Toggle({ checked: draft.preRestoreSnapshot !== false, onChange: function (value) { patch("preRestoreSnapshot", value) }, label: "恢复前落安全快照" })),
            field("恢复后清理快照中不存在的文件", "开=把磁盘上存在、但快照里没有的文件移入回收目录（<dataDir>/restore-trash/<快照 id>/，不是删除）；关=只覆盖不清理（旧文件会留在原地，可能表现为「工作区没了、会话还在未分组」）",
              Toggle({ checked: draft.restorePruneExtraneous !== false, onChange: function (value) { patch("restorePruneExtraneous", value) }, label: "恢复后清理快照中不存在的文件" })),
            field("恢复后自动重启 DSH", "开=apply 成功后自动安排 3 秒后重启（不重启界面不会刷新）；关=只提示手动点「重启 DSH」",
              Toggle({ checked: draft.autoRestartAfterRestore !== false, onChange: function (value) { patch("autoRestartAfterRestore", value) }, label: "恢复后自动重启 DSH" }))),
          h("div", { style: T.group },
            h("span", { style: T.groupHead }, "云端连接"),
            field("host", "自建 SSH 主机地址", textInput(draft.remote.host, function (value) { patchRemote("host", value) }, "backup.example.com")),
            field("port", "SSH 端口", numberInput(draft.remote.port, function (value) { patchRemote("port", value) })),
            field("user", "登录用户", textInput(draft.remote.user, function (value) { patchRemote("user", value) }, "root")),
            field("认证方式", "key 用私钥，password 用口令", h("select", {
              value: draft.remote.authMode === "password" ? "password" : "key", style: T.inputNarrow,
              onChange: function (event) { patchRemote("authMode", event.target.value) },
            },
              h("option", { value: "key" }, "密钥"),
              h("option", { value: "password" }, "口令"))),
            field("密钥路径", "空 = 用插件自生成密钥 keys/id_ed25519", textInput(draft.remote.keyPath, function (value) { patchRemote("keyPath", value) }, "留空使用插件密钥")),
            field("口令", draft.remote.passwordSet ? "已设置；留空保持不变" : "未设置；留空表示不修改",
              h("input", {
                type: "password", value: String(draft.remote.password || ""), placeholder: "留空保持不变", style: T.input,
                onChange: function (event) { patchRemote("password", event.target.value) },
              })),
            field("远端目录", "相对远端 HOME", textInput(draft.remote.root, function (value) { patchRemote("root", value) }, "dsh-backups")),
            h("span", { style: remoteStatus.bad ? T.badLine : T.hint }, remoteStatus.text)),
          h("div", { style: T.group },
            h("span", { style: T.groupHead }, "加密与密钥"),
            field("云端加密", "本地副本始终明文；只加密云端 blob", Toggle({ checked: draft.encryption.enabled !== false, onChange: function (value) { patchEncryption("enabled", value) }, label: "云端加密" })),
            field("口令短语", draft.encryption.passphraseSet ? "已设置；留空保持不变" : "未设置；留空表示不修改",
              h("input", {
                type: "password", value: String(draft.encryption.passphrase || ""), placeholder: "留空保持不变", style: T.input,
                onChange: function (event) { patchEncryption("passphrase", event.target.value) },
              })),
            field("口令环境变量名", "非空时优先读环境变量", textInput(draft.encryption.passphraseEnv, function (value) { patchEncryption("passphraseEnv", value) }, "例如 DCR_PASSPHRASE")),
            h("span", { style: T.hint }, status ? "公钥指纹 " + String(key.fingerprint || "—") : "公钥指纹读取中…"),
            h("span", { style: T.mono }, String(key.publicKey || "尚无公钥（首次启动生成）")),
            h("div", { style: T.acts },
              actionButton(busy === "rotate" ? "轮换中…" : "轮换密钥", rotateKey))))
      }

      return h("div", { style: Object.assign({}, T.page, T.pageTight) },
        h("div", { style: T.inner },

          // 1. 概览
          h("section", { style: T.section },
            h("div", { style: T.sectionHead },
              h("span", { style: T.title }, "概览"),
              h("span", { style: T.hint }, status ? "插件 " + String((status.plugin && status.plugin.name) || LABEL) + " v" + String((status.plugin && status.plugin.version) || "—") : "读取中…")),
            error ? h("div", { style: T.error }, h("span", null, "后端读取失败：" + error), h("span", null, "后端不可达时不会展示空表：确认插件已启用且回环端口 39070 未被占用。")) : null,
            guardAlert && guardAlert.atIso !== dismissedGuard
              ? h("div", { style: T.guardAlert },
                h("span", { style: T.guardTitle }, "检测到 DSH 状态可能被清空"),
                (Array.isArray(guardAlert.reasons) ? guardAlert.reasons : []).map(function (reason, index) {
                  return h("span", { key: "reason-" + index, style: T.guardItem }, "· " + String(reason))
                }),
                h("span", { style: T.guardItem }, "可用快照 " + String(guardAlert.baselineId || "—") + "（" + timeText(guardAlert.baselineCreatedAt) + "）恢复：在下方快照表点「选为恢复目标」。"),
                h("div", { style: T.acts },
                  actionButton("知道了", function () { setDismissedGuard(String(guardAlert.atIso || "")) })))
              : null,
            h("div", { style: T.kpiRow },
              h("div", { style: T.kpi },
                h("span", { style: T.kpiLabel }, "下次自动备份"),
                h("span", { style: T.kpiValue }, runtime.scheduleEnabled === false ? "已关闭" : timeText(runtime.nextRunAt))),
              h("div", { style: T.kpi },
                h("span", { style: T.kpiLabel }, "上次快照"),
                h("span", { style: T.kpiValue }, last ? kindText(last.kind) + " · " + timeText(last.createdAtMs || last.createdAt) : "暂无")),
              h("div", { style: T.kpi },
                h("span", { style: T.kpiLabel }, "上次快照大小"),
                h("span", { style: T.kpiValue }, last ? sizeText(last.totalBytes || last.bytes) : "—")),
              h("div", { style: T.kpi },
                h("span", { style: T.kpiLabel }, "本地快照 / 占用"),
                h("span", { style: T.kpiValue }, num(localInfo.snapshots) + " / " + sizeText(localInfo.bytes)))),
            h("div", { style: T.kpiRow },
              h("div", { style: T.kpi },
                h("span", { style: T.kpiLabel }, "云端连接"),
                h("span", { style: T.kpiValue }, remoteState.configured ? (remoteState.reachable ? "已连接" : "不可达") : "未配置")),
              h("div", { style: T.kpi },
                h("span", { style: T.kpiLabel }, "自动备份时间 / 补跑"),
                h("span", { style: T.kpiValue }, String(runtime.backupTime || (draft ? draft.backupTime : "")) + (runtime.scheduleEnabled === false ? " / 停用" : ""))),
              h("div", { style: T.kpi },
                h("span", { style: T.kpiLabel }, "上次自动备份"),
                h("span", { style: T.kpiValue }, timeText(lastAutoAt)))),
            remoteState.error ? h("div", { style: T.error }, "云端错误：" + String(remoteState.error)) : null,
            h("div", { style: { display: "grid", gap: 6 } },
              h("div", { style: T.sectionHead },
                h("span", { style: T.hint }, job
                  ? "当前任务 " + String(job.type || "") + " · " + jobStateText(job.state) + " · " + String(job.phase || "—") + " · " + num(job.percent) + "%" + (job.message ? " · " + String(job.message) : "")
                  : "当前没有运行中的任务。"),
                h("div", { style: T.acts },
                  jobRunning ? actionButton(busy === "cancel" ? "中止中…" : "中止任务", cancelJob) : null,
                  actionButton(busy === "restart" ? "重启中…" : "重启 DSH", function () { restartDsh("overview") }, T.btn, !canRestart),
                  canRestart ? null : h("span", { style: T.hint }, "未识别可执行文件"))),
              job && job.state === "failed" ? h("span", { style: T.error }, "任务失败：" + String(job.error || "原因未记录")) : null,
              h("div", { style: T.barTrack },
                h("div", { style: Object.assign({}, T.barFill, { width: (job && job.state !== "cancelled" ? Math.max(0, Math.min(100, Number(job.percent || 0))) : 0) + "%" }) })),
              jobNote ? h("div", { style: jobNote.kind === "ok" ? T.okBox : T.error }, jobNote.text) : null,
              restartNote && restartNote.scope === "overview"
                ? h("div", { style: restartNote.kind === "ok" ? T.okBox : T.error }, restartNote.text)
                : null),
            h("span", { style: T.mono }, "dshHome " + String(paths.dshHome || "—") + " · dataDir " + String(paths.dataDir || "—") + " · remoteRoot " + String(paths.remoteRoot || "—"))),

          // 2. 手动备份
          h("section", { style: T.section },
            h("div", { style: T.sectionHead },
              h("span", { style: T.title }, "手动备份"),
              actionButton(jobRunning ? "备份中 " + num(job.percent) + "%" : (busy === "backup" ? "提交中…" : "立即备份"), startBackup, T.btnPrimary)),
            h("span", { style: T.hint }, "POST /backup { kind: 'manual' }：扫描内容集 → 内容寻址去重 → 生成清单 → 按上传开关增量 SFTP，已有任务时后端返回 409。"),
            jobRunning ? h("span", { style: T.hint }, "阶段 " + String(job.phase || "—") + "：" + String(job.message || "运行中") + "，每 1 秒刷新 GET /job。") : null,
            flashFor("overview")),

          // 3. 快照列表
          h("section", { style: T.section },
            h("div", { style: T.sectionHead },
              h("span", { style: T.title }, "本地快照"),
              h("span", { style: T.hint }, num(localRows.length) + " 条")),
            snapshotTable("local", localRows, error ? "后端不可达，无法读取本地快照。" : "还没有本地快照，先点「立即备份」。"),
            h("div", { style: Object.assign({}, T.sectionHead, { marginTop: 8 }) },
              h("span", { style: T.title }, "云端快照"),
              h("span", { style: T.hint }, cloudError ? "读取失败" : num(cloudRows.length) + " 条")),
            cloudError
              ? h("div", { style: T.error }, h("span", null, "云端不可达：" + String(cloudError)), h("span", null, "检查设置里的远端 host / 认证方式，或用「测试连接」定位问题。"))
              : snapshotTable("cloud", cloudRows, remoteState.configured ? "云端还没有快照。" : "尚未配置远端主机。"),
            flashFor("list")),

          // 4. 恢复区
          h("section", { style: T.section },
            h("div", { style: T.sectionHead },
              h("span", { style: T.title }, "恢复区"),
              h("span", { style: T.hint }, target ? "目标已选定" : "尚未选择目标")),
            target
              ? h("div", { style: T.targetCard },
                h("span", { style: T.subTitle }, "目标 " + String(target.id) + " · " + kindText(target.kind) + " · " + timeText(target.createdAtMs) + " · " + sizeText(target.bytes) + " · 来源 " + whereText(target.where)),
                actionButton("清除选择", clearTarget))
              : h("span", { style: T.hint }, "两步恢复：① 在上方快照表点「选为恢复目标」 ② 在下面勾选确认并输入 RESTORE ③ 点「执行恢复」。"),
            h("span", { style: T.hint }, "apply 会先落一份 kind=pre-restore 的本地快照（去重后几乎不占空间），只覆盖清单里的同名路径，不删除多余文件；本次交付未执行过恢复。"),
            h("div", { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } },
              h("input", { id: "dcr-ack", type: "checkbox", checked: acked, onChange: function (event) { setAcked(event.target.checked) } }),
              h("label", { htmlFor: "dcr-ack", style: T.hint }, "我确认将覆盖当前 ~/.dsh 中同名路径"),
              h("input", {
                type: "text", value: phrase, placeholder: "输入 RESTORE", style: T.inputNarrow,
                onChange: function (event) { setPhrase(event.target.value) },
              }),
              actionButton("完整校验（下载+解密）", function () { if (target) startRestore({ id: target.id }, target.where, false) }, T.btn, !target),
              actionButton("执行恢复（apply）", function () { setAsking(true) }, T.btnDanger, !applyReady)),
            restoreResult
              ? h("div", {
                style: restoreResult.autoRestartError ? T.error : (restoreResult.liveSessions > 0 ? T.warnNote : T.okBox),
              },
                h("span", null, "已写入 " + num(restoreResult.files) + " 个文件。"
                  + (restoreResult.liveSessions > 0
                    ? "恢复时检测到 " + num(restoreResult.liveSessions) + " 个会话在写，请立即重启 DSH，否则这些会话可能被追加写坏。"
                    : "")),
                h("span", null, restoreResult.preRestoreSnapshot
                  ? "可回滚到安全快照 " + restoreResult.preRestoreSnapshot + "。"
                  : "本次未生成安全快照（设置里已关闭）。"),
                restoreResult.extraneousMoved > 0
                  ? h("span", null, "已把 " + num(restoreResult.extraneousMoved) + " 个快照中不存在的文件移入回收目录：" + String(restoreResult.extraneousTrash || "—") + "。")
                  : null,
                restoreResult.autoRestart ? h("span", null, "已安排 3 秒后自动重启，界面稍后会自动回来。") : null,
                restoreResult.autoRestartError ? h("span", null, "自动重启失败：" + restoreResult.autoRestartError + "，请手动点「重启 DSH」。") : null,
                restoreResult.liveSessions > 0 || restoreResult.autoRestartError
                  ? h("div", { style: T.acts },
                    actionButton(busy === "restart" ? "重启中…" : "立即重启 DSH", function () { restartDsh("restore") }, T.btn, !canRestart),
                    canRestart ? null : h("span", { style: T.hint }, "未识别可执行文件"))
                  : null)
              : null,
            restartNote && restartNote.scope === "restore"
              ? h("div", { style: restartNote.kind === "ok" ? T.okBox : T.error }, restartNote.text)
              : null,
            flashFor("restore")),

          // 5. 设置：计划 / 云端连接 / 加密与密钥
          h("section", { style: T.section },
            h("div", { style: T.sectionHead },
              h("span", { style: T.title }, "设置"),
              h("span", { style: T.hint }, draft ? "保存只提交表单里的配置项（PUT /config，部分配置）" : "读取中…")),
            draft ? settingsBody() : h("span", { style: T.hint }, "配置读取中…")),

          // 6. 日志尾巴
          h("section", { style: T.section },
            h("div", { style: T.sectionHead },
              h("span", { style: T.title }, "日志尾巴"),
              h("div", { style: T.acts },
                actionButton(logPaused ? "继续刷新" : "暂停刷新", function () { setLogPaused(!logPaused) }),
                actionButton("刷新一次", async function () {
                  try {
                    const data = await api.call("/logs?lines=120")
                    setLogs(Array.isArray(data.lines) ? data.lines : [])
                    setLogNote("")
                  } catch (failure) {
                    const text = errorText(failure)
                    if (text) setLogNote(text)
                  }
                }))),
            h("pre", { ref: logRef, style: T.logBox }, logs.length ? logs.join("\n") : "暂无日志。"),
            h("span", { style: logNote ? T.badLine : T.hint }, logNote
              ? "日志读取失败：" + logNote
              : (logPaused ? "已暂停" : "每 3 秒刷新") + " · GET /logs?lines=120 · 文件 logs/recover.log（最近 2000 行滚动）")),

          asking && target
            ? h("div", { style: T.scrim },
              h("div", { style: T.modal },
                h("span", { style: T.title }, "二次确认：现在执行恢复？"),
                h("span", { style: T.hint }, "目标快照 " + String(target.id) + "（" + whereText(target.where) + "）。恢复会覆盖当前 ~/.dsh 中的同名路径，插件会先写 pre-restore 安全副本再落地。此操作不可撤销。"),
                h("div", { style: T.acts },
                  actionButton("取消", function () { setAsking(false) }),
                  actionButton("确认执行恢复", startApply, T.btnDanger, !applyReady))))
            : null,

          // 贴底悬浮保存条：作为内容主容器的最后一个子元素，整页滚动时一直压住底部
          draft ? h("div", { style: Object.assign({}, T.stickyBar, T.stickyBottom, { marginTop: 8, marginBottom: 24 }) },
            h("div", { style: { flex: "1 1 100%", display: "grid", gap: 6 } },
              testResult ? h("div", { style: testResult.kind === "ok" ? T.okBox : T.error }, testResult.text) : null,
              flashFor("settings")),
            actionButton(busy === "test" ? "测试中…" : "测试连接", testRemote),
            actionButton(busy === "save" ? "保存中…" : "保存设置", saveSettings, T.btnPrimary),
            actionButton(busy === "reload" ? "读取中…" : "重新读取", reloadConfig),
            h("span", { style: T.hint }, dirtyCount > 0 ? "有 " + num(dirtyCount) + " 项未保存" : "没有未保存的改动")) : null));
    }

    function SidebarIcon() {
      return h("span", { "aria-hidden": "true", style: { fontSize: 15, lineHeight: 1 } }, "☁️")
    }

    exports.inject = ["slots"]
    exports.apply = function apply(ctx, config) {
      API = createApi(String((config && config.token) || ""))
      ctx.slots.inject("sidebar.panellist", function () {
        const off = ctx.slots.register({ name: "sidebar.panellist", id: "cloud-recover", order: 118, label: function () { return LABEL } }, SidebarIcon)
        return function () { off() }
      })
      ctx.slots.inject("main", function () {
        const off = ctx.slots.register({ name: "main", key: "cloud-recover", order: 118, label: function () { return LABEL } }, CloudRecoverPage)
        return function () { off() }
      })
    }

    return module.exports
  },
})
