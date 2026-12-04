/**
 * Minimal ustar writer + gzip: turns a snapshot back into one plain .tar.gz
 * without depending on a system tar binary (works on Windows, Linux, macOS).
 */
import { createReadStream, createWriteStream } from 'node:fs'
import { once } from 'node:events'
import { createGzip } from 'node:zlib'

const BLOCK = 512

function octal(value, length) {
  const text = (Number(value) || 0).toString(8)
  return text.padStart(length - 1, '0') + '\0'
}

function splitName(name) {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: '' }
  for (let index = name.length - 1; index > 0; index -= 1) {
    if (name[index] !== '/') continue
    const prefix = name.slice(0, index)
    const rest = name.slice(index + 1)
    if (Buffer.byteLength(rest) <= 100 && Buffer.byteLength(prefix) <= 155) return { name: rest, prefix }
  }
  throw new Error('路径过长，无法写入 tar：' + name)
}

function header(entry) {
  const buffer = Buffer.alloc(BLOCK, 0)
  const { name, prefix } = splitName(entry.name)
  buffer.write(name, 0, 100, 'utf8')
  buffer.write(octal(entry.mode ?? 0o644, 8), 100, 8, 'ascii')
  buffer.write(octal(0, 8), 108, 8, 'ascii')
  buffer.write(octal(0, 8), 116, 8, 'ascii')
  buffer.write(octal(entry.size, 12), 124, 12, 'ascii')
  buffer.write(octal(entry.mtime ?? Math.floor(Date.now() / 1000), 12), 136, 12, 'ascii')
  buffer.write('        ', 148, 8, 'ascii')
  buffer.write('0', 156, 1, 'ascii')
  buffer.write('ustar\0', 257, 6, 'ascii')
  buffer.write('00', 263, 2, 'ascii')
  if (prefix) buffer.write(prefix, 345, 155, 'utf8')
  let sum = 0
  for (const byte of buffer) sum += byte
  buffer.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return buffer
}

function padding(size) {
  const rest = size % BLOCK
  return rest === 0 ? 0 : BLOCK - rest
}

/**
 * @param {Array<{name:string, size:number, mtime?:number, path:string}>} entries
 * @param {string} outPath
 */
export async function writeTarGz(entries, outPath) {
  const out = createWriteStream(outPath)
  const gzip = createGzip({ level: 6 })
  gzip.pipe(out)
  const write = async (chunk) => {
    if (!gzip.write(chunk)) await once(gzip, 'drain')
  }

  try {
    for (const entry of entries) {
      await write(header(entry))
      let written = 0
      const source = createReadStream(entry.path)
      for await (const chunk of source) {
        written += chunk.length
        await write(chunk)
      }
      if (written !== entry.size) throw new Error('文件大小在打包过程中变化：' + entry.name)
      const pad = padding(entry.size)
      if (pad > 0) await write(Buffer.alloc(pad, 0))
    }
    await write(Buffer.alloc(BLOCK * 2, 0))
    gzip.end()
    await once(out, 'finish')
    return outPath
  } catch (error) {
    gzip.destroy()
    out.destroy()
    throw error
  }
}
