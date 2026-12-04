/**
 * Loopback control API. Thin router: every handler is supplied by index.js, which
 * delegates to the engine. CORS is open to the DSH GUI origin; the socket only
 * listens on 127.0.0.1.
 */
import { createServer } from 'node:http'

const MAX_BODY = 4 * 1024 * 1024

function headers(extra = {}) {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type,x-recover-token',
    'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    ...extra,
  }
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) {
      const error = new Error('请求体过大')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    const error = new Error('请求体不是合法 JSON')
    error.status = 400
    throw error
  }
}

/**
 * @param {{port:number, host?:string, getToken:()=>string, routes:Record<string,Function>, log?:(m:string)=>void}} options
 */
export function createControlServer({ port, host = '127.0.0.1', getToken, routes, log = () => {} }) {
  const server = createServer(async (req, res) => {
    const send = (status, payload) => {
      const body = Buffer.from(JSON.stringify(payload), 'utf8')
      res.writeHead(status, headers({ 'content-length': body.length }))
      res.end(body)
    }
    if (req.method === 'OPTIONS') return send(204, {})
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const token = String(getToken?.() ?? '')
    if (token && req.headers['x-recover-token'] !== token) return send(401, { ok: false, error: 'token 不匹配' })

    const key = (req.method ?? 'GET') + ' ' + url.pathname.replace(/\/$/, '')
    const handler = routes[key]
    if (!handler) {
      const allowed = Object.keys(routes).filter((name) => name.split(' ')[1] === url.pathname.replace(/\/$/, ''))
      if (allowed.length > 0) return send(405, { ok: false, error: '方法不允许：' + req.method })
      return send(404, { ok: false, error: '未知接口：' + url.pathname })
    }
    try {
      const body = req.method === 'GET' ? {} : await readBody(req)
      const result = await handler({ body, query: url.searchParams })
      send(200, { ok: true, ...(result ?? {}) })
    } catch (error) {
      const status = Number(error?.status) || 500
      if (status >= 500) log('API 错误 ' + key + '：' + error.message)
      send(status, { ok: false, error: error?.message ?? String(error) })
    }
  })

  return {
    server,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.removeListener('error', reject)
          resolve(server.address())
        })
      })
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
