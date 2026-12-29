/**
 * How often one client may try to get in. Everyone has their own count. There is nothing to guess
 * (passkeys and links are long and random); this keeps a single client from keeping the server busy.
 *
 * Several visitors can have one address, for example when something in between passes them all on as its own.
 * So who shows a passkey or link that exists is counted by that, and not by the address.
 */
import { isIP } from 'node:net'

const BURST = 30
const PER_SECOND = 0.5
const MAX_CLIENTS = 10_000

export class Limits {
  #clients = new Map<string, { left: number; at: number }>()
  #now: () => number
  constructor(now: () => number) {
    this.#now = now
  }

  /** False when this client has to wait. */
  allow(key: string): boolean {
    const now = this.#now()
    const seen = this.#clients.get(key) ?? { left: BURST, at: now }
    const left = Math.min(BURST, seen.left + Math.max(0, now - seen.at) / 1000 * PER_SECOND)
    // Moved to the end, so the front holds the ones longest unseen. Forgetting one only means
    // that it starts afresh: a crowd of clients can never lock out another.
    this.#clients.delete(key)
    this.#clients.set(key, { left: Math.max(0, left - 1), at: now })
    for (const old of this.#clients.keys()) {
      if (this.#clients.size <= MAX_CLIENTS) break
      this.#clients.delete(old)
    }
    return left >= 1
  }
}

/**
 * The address as it is counted. One home or phone has a whole range of IPv6 addresses (/64), so
 * that range is one client. An IPv4 address written as IPv6 (::ffff:192.0.2.1) is that IPv4 address.
 */
export function group(client: string): string {
  if (isIP(client) !== 6) return client
  // The address parser of URLs writes every spelling the same way, in hexadecimal.
  const [front = '', back] = new URL(`http://[${client}]`).hostname.slice(1, -1).split('::')
  const parts = front ? front.split(':') : []
  if (back !== undefined) {
    const tail = back ? back.split(':') : []
    while (parts.length + tail.length < 8) parts.push('0')
    parts.push(...tail)
  }
  if (parts.slice(0, 5).every((part) => part === '0') && parts[5] === 'ffff')
    return parts.slice(6).flatMap((part) => { const n = parseInt(part, 16); return [n >> 8, n & 255] }).join('.')
  return `${parts.slice(0, 4).join(':')}::/64`
}
