/**
 * The questions passkeys answer when signing in. Strangers can ask for any number of them, so
 * they are signed and not remembered: then nobody can push out the question of somebody else.
 * Each is for one purpose, such as signing in: an answer is of no use for anything else.
 * Only one that was answered well is remembered, so that the answer does not work twice.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const TTL = 5 * 60_000
const BODY = 8 + 16

export class LoginQuestions {
  #key = randomBytes(32)
  #used = new Map<string, number>()
  #now: () => number
  constructor(now: () => number) {
    this.#now = now
  }

  #sign(body: Uint8Array, purpose: string): Buffer {
    return createHmac('sha256', this.#key).update(body).update(purpose).digest()
  }

  ask(purpose: string): Uint8Array<ArrayBuffer> {
    const body = randomBytes(BODY)
    body.writeBigUInt64BE(BigInt(this.#now() + TTL))
    return new Uint8Array(Buffer.concat([body, this.#sign(body, purpose)]))
  }

  /** Ours, still in time, and not answered before. */
  isOpen(question: string, purpose: string): boolean {
    const bytes = Buffer.from(question, 'base64url')
    if (bytes.length !== BODY + 32 || bytes.toString('base64url') !== question) return false
    if (!timingSafeEqual(bytes.subarray(BODY), this.#sign(bytes.subarray(0, BODY), purpose))) return false
    return bytes.readBigUInt64BE() > BigInt(this.#now()) && !this.#used.has(question)
  }

  /** To be called once the answer proved right. False when another answer was first. */
  use(question: string, purpose: string): boolean {
    if (!this.isOpen(question, purpose)) return false
    for (const [old, until] of this.#used) if (until <= this.#now()) this.#used.delete(old)
    this.#used.set(question, this.#now() + TTL)
    return true
  }
}
