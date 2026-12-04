/**
 * Content sealing for the cloud side: scrypt-derived key, AES-256-GCM per blob.
 * Blob framing: 'DCRB1' | iv(12) | tag(16) | ciphertext.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const MAGIC = Buffer.from('DCRB1', 'ascii')
const IV_LEN = 12
const TAG_LEN = 16
const KEY_LEN = 32
const MAX_SEAL_BYTES = 512 * 1024 * 1024

export const KDF_DEFAULTS = { name: 'scrypt', N: 32768, r: 8, p: 1 }

export function newSalt() {
  return randomBytes(16).toString('base64')
}

export function deriveKey(passphrase, saltB64, params = {}) {
  const N = params.N ?? KDF_DEFAULTS.N
  const r = params.r ?? KDF_DEFAULTS.r
  const p = params.p ?? KDF_DEFAULTS.p
  return scryptSync(String(passphrase), Buffer.from(saltB64, 'base64'), KEY_LEN, {
    N, r, p, maxmem: 256 * N * r,
  })
}

export function sealBuffer(key, plain) {
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body])
}

export function openBuffer(key, sealed) {
  if (sealed.length < MAGIC.length + IV_LEN + TAG_LEN) throw new Error('加密块被截断')
  if (!sealed.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('不是 dsh-cloud-recover 加密块')
  const iv = sealed.subarray(MAGIC.length, MAGIC.length + IV_LEN)
  const tag = sealed.subarray(MAGIC.length + IV_LEN, MAGIC.length + IV_LEN + TAG_LEN)
  const body = sealed.subarray(MAGIC.length + IV_LEN + TAG_LEN)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  try {
    return Buffer.concat([decipher.update(body), decipher.final()])
  } catch {
    throw new Error('解密失败：口令错误或文件损坏')
  }
}

export function sealFile(key, inPath, outPath) {
  const plain = readFileSync(inPath)
  if (plain.length > MAX_SEAL_BYTES) throw new Error('单个文件超过 512MB，不在支持范围内：' + inPath)
  writeFileSync(outPath, sealBuffer(key, plain))
  return plain.length
}

export function openFile(key, inPath, outPath) {
  const plain = openBuffer(key, readFileSync(inPath))
  writeFileSync(outPath, plain)
  return plain.length
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

/** SHA256:base64 fingerprint of an OpenSSH public key line. */
export function keyFingerprint(publicKeyLine) {
  const parts = String(publicKeyLine ?? '').trim().split(/\s+/)
  if (parts.length < 2) return ''
  const der = Buffer.from(parts[1], 'base64')
  return 'SHA256:' + createHash('sha256').update(der).digest('base64').replace(/=+$/, '')
}
