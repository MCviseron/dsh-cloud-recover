/**
 * SFTP transport for the cloud half. Layout helpers keep the remote tree in one
 * place: <HOME>/<remote.root>/{store/<ab>/<sha>.dcr,snapshots/<id>.json}.
 */
import ssh2 from 'ssh2'
import { readFileSync, statSync } from 'node:fs'
import { posix } from 'node:path'

const { Client } = ssh2

/** 单次 SFTP 请求的默认上限；大文件传输用 TRANSFER_TIMEOUT。 */
const DEFAULT_OP_TIMEOUT = 120000
const TRANSFER_TIMEOUT = 30 * 60000

/** ssh2 hangs isDirectory() off attrs, not off the directory entry itself. */
function isDirEntry(entry) {
  if (typeof entry?.isDirectory === 'function') return entry.isDirectory()
  if (typeof entry?.attrs?.isDirectory === 'function') return entry.attrs.isDirectory()
  return String(entry?.longname ?? '').startsWith('d')
}

/** Errors that mean the channel died rather than the request being wrong. */
function isChannelError(error) {
  const text = String(error?.message ?? '')
  return /SFTP session termination|No response from server|Channel open failure|Not connected|ECONNRESET|EPIPE|session has ended|超时|ETIMEDOUT/i.test(text)
}

function asBuffer(value) {
  if (!value) return ''
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value)
}

export class RemoteTransport {
  constructor(remote, { keyPath = '', log = () => {} } = {}) {
    this.remote = remote
    this.keyPath = keyPath
    this.log = log
    this.client = null
    this.sftp = null
    this.connecting = null
    this.home = ''
    this.base = ''
    /** Directories already created in this session — one mkdir chain per directory, ever. */
    this.knownDirs = new Set()
  }

  get configured() {
    return Boolean(this.remote?.host)
  }

  async connect() {
    if (this.client) return this
    if (this.connecting) return this.connecting
    this.connecting = this.#open()
    try {
      await this.connecting
      return this
    } finally {
      this.connecting = null
    }
  }

  #reset() {
    if (this.client) {
      try {
        this.client.end()
      } catch {}
    }
    this.client = null
    this.sftp = null
    this.knownDirs.clear()
  }

  async #open() {
    if (!this.configured) throw new Error('未配置远端主机')
    try {
      return await this.#handshake()
    } catch (error) {
      // One retry: sshd occasionally closes a fresh session while it is still settling.
      if (!isChannelError(error) && !/handshake|timeout/i.test(String(error?.message))) throw error
      this.#reset()
      await new Promise((resolve) => setTimeout(resolve, 800))
      return this.#handshake()
    }
  }

  async #handshake() {
    const options = {
      host: this.remote.host,
      port: Number(this.remote.port) || 22,
      username: this.remote.user || 'root',
      readyTimeout: 25000,
      keepaliveInterval: 15000,
    }
    if (this.remote.authMode === 'password') {
      if (!this.remote.password) throw new Error('认证方式为密码，但未填写密码')
      options.password = this.remote.password
    } else {
      if (!this.keyPath) throw new Error('认证方式为密钥，但没有可用的私钥路径')
      options.privateKey = readFileSync(this.keyPath)
    }
    const client = new Client()
    await new Promise((resolve, reject) => {
      client.once('ready', resolve)
      client.once('error', reject)
      client.connect(options)
    })
    this.client = client
    this.sftp = await new Promise((resolve, reject) => {
      client.sftp((error, sftp) => (error ? reject(error) : resolve(sftp)))
    })
    const home = await this.exec('printf %s "$HOME"')
    this.home = (home.stdout || '').trim() || (this.remote.user === 'root' ? '/root' : '/' + this.remote.user)
    this.base = posix.join(this.home, this.remote.root || 'dsh-backups')
    return this
  }

  /**
   * One SFTP request with a hard deadline. Without this a half-open TCP connection
   * (网络被拔掉、机器休眠) never settles and the whole job hangs at "校验 7%".
   */
  #invoke(method, args, timeoutMs = DEFAULT_OP_TIMEOUT) {
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        const error = new Error('远端操作超时（' + method + '，' + Math.round(timeoutMs / 1000) + ' 秒无响应）：网络可能已中断')
        error.code = 'ETIMEDOUT'
        reject(error)
        this.#reset()
      }, timeoutMs)
      timer.unref?.()
      this.sftp[method](...args, (error, result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(result)
      })
    })
  }

  async #callTimed(method, args, timeoutMs) {
    if (!this.sftp) await this.connect()
    try {
      return await this.#invoke(method, args, timeoutMs)
    } catch (error) {
      if (!isChannelError(error)) throw error
      // A dropped channel is transient: reset, reconnect once, retry the operation.
      this.#reset()
      await this.connect()
      return this.#invoke(method, args, timeoutMs)
    }
  }

  /** Every SFTP call opens the connection on demand, so callers cannot forget it. */
  #call(method, ...args) {
    return this.#callTimed(method, args, DEFAULT_OP_TIMEOUT)
  }

  async exec(command) {
    return new Promise((resolve, reject) => {
      this.client.exec(command, (error, stream) => {
        if (error) return reject(error)
        let stdout = ''
        let stderr = ''
        stream.on('data', (chunk) => {
          stdout += chunk.toString('utf8')
        })
        stream.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8')
        })
        stream.on('close', (code) => resolve({ code, stdout, stderr }))
      })
    })
  }

  async stat(remotePath) {
    try {
      return await this.#call('stat', remotePath)
    } catch {
      return null
    }
  }

  async ensureDir(remotePath) {
    const parts = posix.normalize(remotePath).split('/')
    let current = parts[0] === '' ? '' : parts[0]
    for (const part of parts.slice(1)) {
      current = current === '' ? '/' + part : current + '/' + part
      try {
        await this.#call('mkdir', current)
      } catch {}
    }
    const info = await this.stat(remotePath)
    if (!info || !info.isDirectory()) throw new Error('远端目录不可用：' + remotePath)
    return remotePath
  }

  async ensureDirCached(remotePath) {
    if (this.knownDirs.has(remotePath)) return remotePath
    await this.ensureDir(remotePath)
    this.knownDirs.add(remotePath)
    return remotePath
  }

  async upload(localPath, remotePath) {
    await this.ensureDirCached(posix.dirname(remotePath))
    // 先落到 .part 再 rename：中断时不会留下一个"存在但被截断"的 blob，
    // 而现存判断只看文件名，截断文件会被当成已完成。
    const temp = remotePath + '.part'
    await this.#callTimed('fastPut', [localPath, temp], TRANSFER_TIMEOUT)
    try {
      await this.#callTimed('rename', [temp, remotePath], DEFAULT_OP_TIMEOUT)
    } catch (error) {
      await this.unlink(temp)
      throw error
    }
    // 落盘后再核对一次大小：rename 成功不等于字节都到了（磁盘满、服务端中断）。
    const localSize = statSync(localPath).size
    const remote = await this.stat(remotePath)
    if (!remote || remote.size !== localSize) {
      await this.unlink(remotePath)
      throw new Error('上传后大小不一致（本地 ' + localSize + ' 字节，远端 ' + (remote ? remote.size : '缺失') +
        '），已删除远端文件：' + remotePath)
    }
    return remotePath
  }

  async download(remotePath, localPath) {
    await this.#callTimed('fastGet', [remotePath, localPath], TRANSFER_TIMEOUT)
    return localPath
  }

  async readFile(remotePath) {
    try {
      return asBuffer(await this.#call('readFile', remotePath))
    } catch {
      return null
    }
  }

  async writeFile(remotePath, text) {
    await this.ensureDirCached(posix.dirname(remotePath))
    // 同样是原子写：清单写到一半断网会变成不可解析的 JSON
    const temp = remotePath + '.part'
    await this.#call('writeFile', temp, Buffer.from(text, 'utf8'))
    try {
      await this.#call('rename', temp, remotePath)
    } catch (error) {
      await this.unlink(temp)
      throw error
    }
    return remotePath
  }

  async readdir(remotePath) {
    try {
      return await this.#call('readdir', remotePath)
    } catch (error) {
      if (error?.code === 2) return null
      throw error
    }
  }

  async unlink(remotePath) {
    try {
      await this.#call('unlink', remotePath)
      return true
    } catch {
      return false
    }
  }

  // ---- layout helpers -----------------------------------------------------

  snapshotPath(id) {
    return posix.join(this.base, 'snapshots', id + '.json')
  }

  blobPath(sha) {
    return posix.join(this.base, 'store', sha.slice(0, 2), sha + '.dcr')
  }

  async blobExists(sha) {
    return Boolean(await this.stat(this.blobPath(sha)))
  }

  /** Shas already present in one bucket, read with a single readdir. */
  async bucketIndex(prefix) {
    const files = (await this.readdir(posix.join(this.base, 'store', prefix))) ?? []
    return new Set(files.filter((file) => file.filename.endsWith('.dcr')).map((file) => file.filename.slice(0, -4)))
  }

  async listManifests() {
    await this.connect()
    const entries = (await this.readdir(posix.join(this.base, 'snapshots'))) ?? []
    const out = []
    for (const entry of entries) {
      if (!entry.filename.endsWith('.json')) continue
      const text = await this.readFile(posix.join(this.base, 'snapshots', entry.filename))
      if (!text) continue
      try {
        out.push(JSON.parse(text))
      } catch {}
    }
    return out.sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0))
  }

  async deleteSnapshot(id) {
    return this.unlink(this.snapshotPath(id))
  }

  async blobShas() {
    await this.connect()
    const storeDir = posix.join(this.base, 'store')
    const buckets = (await this.readdir(storeDir)) ?? []
    const out = []
    for (const bucket of buckets) {
      if (!isDirEntry(bucket)) continue
      const files = (await this.readdir(posix.join(storeDir, bucket.filename))) ?? []
      for (const file of files) {
        if (file.filename.endsWith('.dcr')) out.push(file.filename.slice(0, -4))
      }
    }
    return out
  }

  async freeBytes() {
    await this.connect()
    const result = await this.exec("df -Pk '" + this.base + "' 2>/dev/null | tail -1 | awk '{print $4}'")
    const kb = Number((result.stdout || '').trim())
    return Number.isFinite(kb) ? kb * 1024 : null
  }

  /** Probe used by the sidebar's "测试连接" button. */
  async probe() {
    const startedAt = Date.now()
    await this.connect()
    await this.ensureDir(this.base)
    await this.ensureDir(posix.join(this.base, 'store'))
    await this.ensureDir(posix.join(this.base, 'snapshots'))
    const marker = posix.join(this.base, '.probe')
    await this.writeFile(marker, new Date().toISOString())
    const echoed = await this.readFile(marker)
    await this.unlink(marker)
    return {
      latencyMs: Date.now() - startedAt,
      remoteRoot: this.base,
      writable: Boolean(echoed),
      freeBytes: await this.freeBytes(),
      // ssh2 keeps the negotiated SFTP protocol version on the wrapper after the handshake.
      sftpVersion: this.sftp?._version >= 0 ? String(this.sftp._version) : null,
    }
  }

  close() {
    this.#reset()
  }
}
