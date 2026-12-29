/** Encrypting small things on disk, such as keys, with one secret that is kept beside them. What that is worth: docs/secrets.md. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeWhole } from './whole-file.ts'

/** The file with what the keys of the copies are sealed with, and those the person gave. */
export const SECRET = 'handed.key'
/**
 * What the keys of the copies are sealed with. A conversation can work in any folder, so there is no
 * place where Claude cannot look. So it is in a file that nobody may read, and we only for a moment
 * at the start: to change that, Claude has to ask. (Root could read it, but we do not run as root.)
 */
export function secretOf(folder: string): Buffer {
  const path = join(folder, SECRET)
  if (existsSync(path)) {
    chmodSync(path, 0o600)
    try {
      const secret = readFileSync(path)
      if (secret.length === 32) return secret
    } finally {
      chmodSync(path, 0)
    }
    // Cut off while it was made, so nothing was sealed with it yet.
    rmSync(path)
  }
  const secret = randomBytes(32)
  // On the disk before anything is sealed with it: without it nothing opens again.
  writeWhole(path, secret, 0)
  return secret
}
export function sealed(key: Buffer, secret: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  return Buffer.concat([iv, cipher.update(key), cipher.final(), cipher.getAuthTag()]).toString('hex')
}
/** Fails when this was sealed with another secret: the data folder was put back without that file. */
export function unsealed(given: string, secret: Buffer): Buffer {
  const all = Buffer.from(given, 'hex')
  const cipher = createDecipheriv('aes-256-gcm', secret, all.subarray(0, 12), { authTagLength: 16 }).setAuthTag(all.subarray(-16))
  return Buffer.concat([cipher.update(all.subarray(12, -16)), cipher.final()])
}
