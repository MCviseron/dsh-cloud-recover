# dsh-cloud-recover

> Content-addressed snapshots of `~/.dsh`, encrypted and pushed to your own SSH host over SFTP — with a one-click restore.

`dsh-cloud-recover` is a disaster-recovery plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). On a daily schedule (or whenever you press the button) it captures the parts of `~/.dsh` that actually matter — full session transcripts, `storages`, profile configuration and plugin data — deduplicates them by content hash, encrypts them and uploads them to **a server you already own** over SFTP. When DSH fails to boot or your data gets deleted, you restore from a local or cloud snapshot.

**No cloud account, no object-storage SDK, no domain, no TLS certificate, no ICP filing.** A single small VPS that you can SSH into is enough.

[简体中文](./README.md) · English

## ✨ Features

- 🗓️ **Daily automatic snapshot** at a local `HH:MM` (default `22:00`), with a **catch-up run** on startup when today's run has not happened yet.
- 📖 **Back up while you keep working**: a backup is read-only — it takes no file locks, does not pause sessions and does not wait for an idle moment; at worst the tail end of the current turn misses that one snapshot, and files it cannot read never break the whole snapshot. Details: [docs/FAQ.md](./docs/FAQ.md) (Chinese).
- 🧬 **Content-addressed incrementality**: blobs are named by their content sha256, so identical content is stored and uploaded once. Uploads probe existing remote blobs with an SFTP `stat` and skip them.
- 🔐 **Encrypted in the cloud**: AES-256-GCM chunked envelope with a `scrypt`-derived key (fresh salt per snapshot, parameters recorded in the manifest).
- 🖥️ **First-level sidebar page**: overview, manual backup, local and cloud snapshot tables, settings, restore area and a log tail in one place.
- ☁️ **Your own cloud**: any host running OpenSSH, authenticated by an ed25519 key (the plugin can generate one) or by password.
- ♻️ **One-click restore**: `dry-run` downloads, decrypts and verifies without writing a single file; `apply` first takes an ordinary local snapshot of kind `pre-restore` (content-addressed, so it usually costs almost no extra space), and reports its id as `preRestoreSnapshot` in the restore result — roll back by running the same restore/export path against that snapshot.
- 🧯 **Restore is complete, then DSH restarts itself**: `apply` runs four stages (download and verify every blob → optional `pre-restore` snapshot → write back from local blobs only → move orphans aside) and **never blocks on live sessions**. Files that exist on disk but not in the snapshot are **moved** (not deleted) into `<dataDir>/restore-trash/<snapshot id>/` — that is what makes a rollback really reach the snapshot's state (`restorePruneExtraneous`, on by default; same scope rules as snapshotting, so `node_modules`/`attachments`/`runtimes` are never touched, and an empty manifest is skipped). Afterwards DSH **restarts automatically** (`autoRestartAfterRestore`, on by default, via `POST /system/restart` → `cmd /c start /b powershell …`, never `detached`, plus a `restart helper start` log marker that must appear or the call reports failure); the `pre-restore` snapshot can be turned off with `preRestoreSnapshot: false`.
- 🗂️ **Collapsible snapshot lists**: both the local and cloud tables start collapsed showing the newest 2 entries (newest first), each with its own "expand all N / collapse" control; fewer than 2 entries render as-is.
- 🧾 **Cloud-side retention policy**: how many snapshots the shared server keeps lives in `policy.json` on the server (versioned, `GET /policy` / `PUT /policy`), so two machines driving the same server no longer fight over it. A missing policy is **never auto-created** (the local `cloudRetention` is used until someone saves), an unreachable policy **skips pruning entirely**, and snapshots newer than `graceMinutes` (30 by default) are never deleted. `localRetention`, cache TTL and content scopes stay per-machine — they describe local resources, not shared state.
- 🧹 **Retention policy**: 14 local and 30 cloud snapshots by default; older ones are pruned strictly inside this plugin's namespace.
- 🗄️ **Temporary cache reclaimed automatically**: blobs fetched only for a verification or restore and **referenced by no local snapshot** are swept after `blobCacheTtlHours` idle (**1 hour** by default, configurable 1–720) — the clock runs from the **last use** (a read hit refreshes the mtime), the whole round is skipped while a job or a download runs, and only unreferenced expired blobs under `local/store` are touched, so snapshots and cloud archives are never deleted by it. Existing configs need no edit: the old `blobCacheTtlMinutes` key migrates as `ceil(minutes / 60)` (minimum 1 hour).
- 💽 **Relocatable data directory**: `config.json` (passphrase included) stays fixed at `%USERPROFILE%\dsh-cloud-recover`, while `keys/`, `local/`, `logs/` and `state.json` can be moved to another disk with `POST /datadir` (old directory kept, effective after restart).
- 🛟 **Emergency guard (alerts only)**: when the session count drops from ≥5 to 0, the plugin count from ≥3 to 0, or `profiles/<profile>/package.json` disappears, the sidebar raises an alert (at most one per 30 minutes); it **never writes `~/.dsh`, never restores and never deletes anything**.
- 🧰 **CLI fallback**: with DSH down, `scripts/dcr.mjs` (installed as the `dsh-cloud-recover` command) still does `list`, `materialize` and `restore`.
- 🎛️ **Trimmable scope**: attachments, skins, `node_modules` and `dsh-runtimes` are **off** by default (about 650 MB together) and can be enabled one by one.
- 🔒 **Loopback-only control plane**: the local HTTP API binds `127.0.0.1` and nothing else.

## 📸 Screenshots

> To be added. This repository ships no UI captures yet; once installed, the sidebar entry **Cloud Backup** is this page.

| Overview + manual backup | Local / cloud snapshot lists | Settings and restore |
| --- | --- | --- |
| To be added | To be added | To be added |

## 📦 Installation

### Requirements

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) with the Web GUI
- Node.js `^22.19.0 || >=24`
- pnpm `10.x`
- Any SSH-reachable server (**optional** — local-only snapshots work without one)

### Install with a link

From the profile directory you want the plugin in:

```sh
# 1) enter the profile directory (desktop profile shown; PowerShell: cd "$env:USERPROFILE\.dsh\profiles\desktop")
cd "$USERPROFILE/.dsh/profiles/desktop"

# 2) link this checkout into the profile
pnpm add dsh-cloud-recover@link:D:/Program/DSH-Plugin-Class/dsh-cloud-recover
```

> **The dependency name must be the bare package name `dsh-cloud-recover`**, identical to `name` in the repository `package.json`. A scoped name or an alias hides the package's `dsh.bundle.patch` from DSH.

### Register the roster row

The repository ships `cordis.patch.yml`, declared by `dsh.bundle.patch` in `package.json`, and DSH applies it on load. The inserted row reads:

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

If you maintain the profile `cordis.patch.yml` by hand, paste that block in: `id` must be the plugin id `cloud-recover`, `name` must be the package name, and the `config` keys are the initial values from the [configuration table](#-configuration) (afterwards `<dataDir>/config.json` wins).

### Reload the GUI

Reload the Web GUI (`Ctrl+R`, or restart `dsh web`). A **Cloud Backup** icon in the sidebar means the plugin loaded; clicking it opens the sectioned page (Overview / Backup / Snapshots / Settings / Restore / Logs).

### Uninstall

```sh
cd "$USERPROFILE/.dsh/profiles/desktop"
pnpm remove dsh-cloud-recover
```

Reload the GUI. Uninstalling does **not** delete the data directory or your local snapshots (see [Data layout](#-data-layout)) — clean those up manually if you want them gone.

## 🚀 Quick start

Goal: **a local snapshot within ten minutes, and the same snapshot encrypted on your own server.**

1. **Take a local-only snapshot first** (works with no remote configured): sidebar → **Back up now** → when the progress bar finishes, the local table shows `snap-YYYYMMDD-HHMMSS` with kind `manual`.
2. **Fill in the remote**: `remote.host`, `remote.port`, `remote.user`, `remote.authMode` and `remote.root`, then save. The cloud connection indicator should turn reachable.
3. **Establish trust**: follow [docs/SERVER-SETUP.md](./docs/SERVER-SETUP.md) and paste the public key shown in Settings into the server's `~/.ssh/authorized_keys`.
4. **Test the connection**: the button must return `writable: true` plus a `freeBytes` figure — that single call verifies writability and remaining space.
5. **Back up again** with `uploadEnabled` on: the cloud table now lists the same snapshot id, and the *Encrypted* column reads yes.
6. **Verify**: `files` and `bytes` must match between the local and cloud rows; run `dry-run` on the cloud snapshot from the restore area — it downloads, decrypts and verifies every blob without writing anything.

## ☁️ Server-side setup

The server needs exactly two things: **OpenSSH with the SFTP subsystem** and **a writable directory**.

- Remote layout: `<remote.root>/store/<ab>/<sha256>.dcr` and `<remote.root>/snapshots/<id>.json`.
- An ed25519 key is preferred: the plugin generates the pair in its data directory on first start, and you paste the public key into `~/.ssh/authorized_keys`. Password authentication stays available for compatibility.
- **No domain, no certificate, no ICP filing**: SFTP rides the SSH port (22 by default, configurable) and is not an HTTP service.

Full walkthrough (directory, public key, permissions, disk watermarks, firewall, verification) in **[docs/SERVER-SETUP.md](./docs/SERVER-SETUP.md)**.

## ♻️ Restore

The chain is **the newest snapshot manifest plus incremental blobs**: the manifest records each file's original relative path and content hash, the blob store returns content by hash, and a missing blob means an unbuildable file. Two paths:

- **One-click restore** while DSH runs: `dry-run` first, then `apply` (tick the confirmation box and type `RESTORE`).
- **When DSH will not start**: the CLI `scripts/dcr.mjs` (`list` / `materialize` / `restore`) needs no host process.

Points to remember: `apply` first takes a local snapshot of kind `pre-restore` (content-addressed, so it usually costs almost no extra space) and reports its id as `preRestoreSnapshot`; to roll back, run the restore/export path again against that snapshot (`dsh-cloud-recover list` shows it — use its id). Restore only writes the paths listed in the manifest, so files absent from the snapshot are never deleted. And **DSH must be restarted after a restore**.

> **This delivery has never executed a restore.** Buttons, dry-run and the CLI are all in place, but no `apply` was ever run against real data while shipping 0.1.0.

Steps, CLI usage and risks: **[docs/RESTORE.md](./docs/RESTORE.md)**.

## ⚙️ Configuration

The config file is `<dataDir>/config.json`; the roster row's `config` only seeds it. Defaults match the contract ([docs/CONTRACT.md](./docs/CONTRACT.md) §2, with `lib/config.js` as the single authority):

| Key | Default | Meaning |
| --- | --- | --- |
| `version` | `1` | Config file version |
| `enabled` | `true` | Whole-plugin switch |
| `port` | `39070` | Loopback control API port (`127.0.0.1` only) |
| `token` | empty | When non-empty, requests must carry `x-recover-token` |
| `scheduleEnabled` | `true` | Daily automatic backup |
| `backupTime` | `'22:00'` | Daily run time, local clock, `HH:MM` |
| `catchUp` | `true` | Run once at startup if today's run was missed |
| `localRetention` | `14` | Local snapshots kept |
| `cloudRetention` | `30` | Cloud snapshots kept |
| `uploadEnabled` | `true` | Upload after building a snapshot |
| `emergencyGuard` | `false` | Emergency guard: alerts only, no writes to `~/.dsh`, no automatic restore, no automatic deletion |
| `scopes.sessions` | `true` | `~/.dsh/sessions` (full transcripts) |
| `scopes.storages` | `true` | `~/.dsh/storages` (workspace / schedule / caches) |
| `scopes.profilesConfig` | `true` | `package.json`, `cordis.patch.yml`, `pnpm-lock.yaml` under `profiles/<p>/` |
| `scopes.rootFiles` | `true` | Small root-level files (`*.json`, `.anonymous-user-id`, `.dshw-*`) |
| `scopes.credentials` | `true` | `.credentials.yaml` (can be disabled; see [Security](#-security)) |
| `scopes.pluginData` | `true` | Plugin data (`*-plugin`, `task-board`, `.agent-presets`, `dsh-usage`, `llm-deepseek`) |
| `scopes.attachments` | `false` | `~/.dsh/attachments` (about 189 MB) |
| `scopes.skins` | `false` | `skin-center` + `skins` (about 314 MB) |
| `scopes.nodeModules` | `false` | `profiles/<p>/node_modules` (about 152 MB, reinstallable) |
| `scopes.runtimes` | `false` | `dsh-runtimes` (about 89 MB, re-downloadable) |
| `remote.host` | empty | Remote host |
| `remote.port` | `22` | SSH/SFTP port |
| `remote.user` | `'root'` | Login account |
| `remote.authMode` | `'key'` | `'key'` or `'password'` |
| `remote.keyPath` | empty | Empty means the generated `<dataDir>/keys/id_ed25519` |
| `remote.password` | empty | Only used when `authMode === 'password'` |
| `remote.root` | `'dsh-backups'` | Directory relative to the remote `$HOME` |
| `encryption.enabled` | `true` | Encrypt cloud content (local stays plaintext) |
| `encryption.passphrase` | empty | Stored in the local `config.json` (`0600`) — trade-off in [SECURITY.md](./SECURITY.md) |
| `encryption.passphraseEnv` | empty | When non-empty, read from this environment variable first |
| `dshHome` | empty | Empty means `process.env.DSH_HOME ?? ~/.dsh` |
| `dataDir` | empty | Empty means `%USERPROFILE%\dsh-cloud-recover` (deliberately outside `~/.dsh`); `local/`, `keys/`, `logs/` and `state.json` can be relocated with `POST /datadir` while `config.json` stays put |
| `profile` | empty | Empty means `'desktop'` |

**Redaction**: `GET /status` and `GET /config` always return an empty string for `remote.password` and `encryption.passphrase`, exposing only the booleans `remote.passwordSet` and `encryption.passphraseSet`. `PUT /config` treats an empty string as "keep the current value" and `null` or `'-'` as "clear it".

## 🗂️ Data layout

There are two pieces on this machine: a **fixed config root** and a **relocatable data directory**.

The config root (fixed) `%USERPROFILE%\dsh-cloud-recover\` holds only `config.json` (configuration and passphrase, `0600`) — moving the data directory never touches it.

The data directory `<dataDir>` (same path by default, **outside `~/.dsh`** so a snapshot never shares the fate of the data it is meant to rescue):

```text
keys/id_ed25519  keys/id_ed25519.pub     # ed25519, generated on first start, 0600
local/store/<ab>/<sha256>                # plaintext blobs, content-addressed and deduplicated
local/snapshots/<id>.json                # manifests (including the kind: pre-restore snapshot taken before apply)
logs/recover.log                         # rolling log (last 2000 lines)
state.json                               # runtime state and guard throttling
```

**Moving it to another disk**: `POST /datadir { path }` copies the data directory across and answers `{ ok, from, to, copied, bytes, oldKept, restartRequired }` — the old directory is **kept** and the new path takes effect **after a host restart**; a path inside `~/.dsh` is refused, and a target that already holds entries of the same name is refused instead of overwritten. A whole-disk failure or wiping the entire home directory takes a same-disk backup with it, which is exactly why the data directory deserves its own disk.

Remote `<remote.root>` (relative to the remote `$HOME`):

```text
store/<ab>/<sha256>.dcr                  # AES-256-GCM encrypted blobs
snapshots/<id>.json                      # manifests (plaintext metadata, encrypted content)
```

Snapshot ids look like `snap-YYYYMMDD-HHMMSS` (local clock). In a manifest, `files[].p` is a forward-slash path relative to `dshHome`, `h` is the content sha256, plus size and mtime. **Manifests are plaintext and carry paths and hashes only**, so cloud entries can be listed without decrypting anything, while transcripts and credentials live inside blobs as ciphertext.

## 📁 Project layout

```text
dsh-cloud-recover/
├── lib/
│   ├── index.js        # Host entry: name / DEFAULT_CONFIG / apply(ctx)
│   ├── config.js       # config loading, defaults, redaction, time parsing
│   ├── crypto.js       # scrypt derivation + AES-256-GCM chunked envelope
│   ├── stats.js        # scans DSH state: sessions/workspaces/plugins/tasks + scope set
│   ├── store.js        # local snapshot repository (blob dedup + manifest)
│   ├── transport.js    # ssh2 SFTP: connect/upload/list/download/delete/probe
│   ├── archive.js      # snapshot build, upload, retention, pruning
│   ├── restore.js      # restore: dry-run / apply (takes a pre-restore snapshot first)
│   ├── server.js       # loopback HTTP API
│   ├── scheduler.js    # daily timer + missed-run catch-up
│   └── client.js       # browser half: sidebar button + first-level page
├── scripts/dcr.mjs     # CLI: list / materialize / restore with DSH down
├── docs/               # CONTRACT / SERVER-SETUP / CLIENT-SETUP / RESTORE / FAQ
├── cordis.patch.yml    # profile roster row (id: cloud-recover)
└── package.json
```

Implementation details live in the sources (for example `lib/transport.js` and `lib/crypto.js`); everything here describes the contract's shape only.

## ❓ FAQ

- **Do I need a cloud server?** No; local-only snapshots work, but off-site is the point of a snapshot.
- **Do I need a domain, certificate or filing?** None of them — this is SSH/SFTP, not HTTP.
- **Are attachments and skins backed up?** Not by default (about 650 MB together); enable them per scope.
- **Does uninstalling delete my snapshots?** No; the data directory is independent of `~/.dsh`.

More (forgotten passphrase, new machine, port conflicts, unreachable cloud, disk sizing) in **[docs/FAQ.md](./docs/FAQ.md)**.

| Document | Contents |
| --- | --- |
| [docs/CONTRACT.md](./docs/CONTRACT.md) | Frozen contract: config, layout, manifest, HTTP API, page, hard rules (single authority) |
| [docs/SERVER-SETUP.md](./docs/SERVER-SETUP.md) | Server: OpenSSH, public key, permissions, disk watermarks, verification |
| [docs/CLIENT-SETUP.md](./docs/CLIENT-SETUP.md) | Client: link install, roster, data directory, key generation, settings table |
| [docs/RESTORE.md](./docs/RESTORE.md) | Restore runbook: chain, one-click, CLI, pre-restore, restart |
| [docs/FAQ.md](./docs/FAQ.md) | FAQ (Chinese), including what happens to a session you are using while a backup runs |
| [docs/RELEASING.md](./docs/RELEASING.md) | Release runbook: first manual publish, NPM_TOKEN + tag-driven CI (Chinese) |
| [SECURITY.md](./SECURITY.md) | Security model, encryption, passphrase trade-off, reporting |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Contributing |
| [CHANGELOG.md](./CHANGELOG.md) | Changelog |

`docs/*.md` together with `SECURITY.md`, `CONTRIBUTING.md` and `CHANGELOG.md` are written in Chinese.

## 🔒 Security

- **You hold both ends**: content is encrypted before it leaves the machine (AES-256-GCM with `scrypt`), and the server only ever holds ciphertext plus plaintext manifests.
- **Plaintext manifests are a deliberate trade-off**: paths and hashes stay readable so cloud entries can be listed without downloading, at the cost of exposing directory structure and rough sizes.
- **The passphrase sits in the local `config.json` (`0600`)**: that buys unattended daily backups; on a shared machine, or when that file syncs to a cloud drive, switch to `encryption.passphraseEnv`.
- **The control plane binds `127.0.0.1` only**; set `token` for an additional `x-recover-token` check.
- **Prefer a key for SFTP** (ed25519); password authentication is compatibility only. On the server, use a dedicated account and keep the backup root restricted.
- **Never paste a cloud provider API key into any plugin configuration** — this plugin only needs SSH login credentials.
- **0.1.8 fixes a cross-snapshot KDF salt mismatch**: every snapshot used to derive its own salt while blobs are shared by content hash, so blobs referenced from an older upload could not be opened ("decrypt failed: wrong passphrase or corrupt file"). The salt now lives in `encryption.kdfSalt` with `encryption.knownSalts` providing a multi-salt fallback; **no re-upload is needed** after upgrading — just run the restore again.

Details in [SECURITY.md](./SECURITY.md).

## 📄 License

[Apache-2.0](./LICENSE)
