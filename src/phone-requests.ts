/**
 * A computer asks a phone to sign it in, or to confirm one thing. The request is shown as a QR code; the computer
 * keeps the secret that collects the answer, so seeing the QR code gives nothing.
 *
 * Strangers can start any number of these, so they are sealed and handed out, not remembered:
 * nobody can push out the request of somebody else. Only a decision is remembered, and that
 * takes a passkey.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'

export const PHONE_REQUEST_TTL = 2 * 60_000
/** For the computer to collect an answer that was given at the last moment. */
const COLLECT = 30_000
const CHOICES = 6
const IV = 12
const TAG = 16
const ID = 16

export interface PhoneRequest {
  id: string
  /** What asks, in words of our own. */
  browser: string
  address: string | null
  askedAt: number
  /** What the answer is for, and all it is for. Empty: signing in. */
  purpose: string
}
type Allowed = { personId: string; passkeyId: string }
type Decision = { until: number; allowedBy: Allowed | null }

const idOf = (secret: string) => createHash('sha256').update(secret).digest().subarray(0, ID)

export class PhoneRequests {
  #key = randomBytes(32)
  #decisions = new Map<string, Decision>()
  #now: () => number
  constructor(now: () => number) {
    this.#now = now
  }

  start(browser: string, address: string | null, purpose = ''): { request: string; secret: string; number: number } {
    const secret = randomBytes(32).toString('base64url')
    const id = idOf(secret)
    const time = Buffer.alloc(8)
    time.writeBigUInt64BE(BigInt(this.#now()))
    const iv = randomBytes(IV)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv, { authTagLength: TAG })
    const sealed = [cipher.update(Buffer.concat([id, time, Buffer.from(`${browser}\n${address ?? ''}\n${purpose}`)])), cipher.final()]
    const request = Buffer.concat([iv, ...sealed, cipher.getAuthTag()]).toString('base64url')
    return { request, secret, number: this.#numbers(id.toString('hex'))[0]! }
  }

  /** Two-digit numbers that belong to this request. The first is the one the computer shows. */
  #numbers(id: string): number[] {
    const found = new Set<number>()
    for (let round = 0; found.size < CHOICES; round++)
      for (const byte of createHmac('sha256', this.#key).update(`${id} ${round}`).digest())
        // Below 180, so that every number is as likely as another.
        if (byte < 180 && found.size < CHOICES) found.add(10 + (byte % 90))
    return [...found]
  }
  /** For the phone to choose from. In order of size, which does not tell which one is right. */
  choices({ id }: PhoneRequest): number[] {
    return this.#numbers(id).sort((a, b) => a - b)
  }

  #unseal(request: string): PhoneRequest | null {
    try {
      const bytes = Buffer.from(request, 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', this.#key, bytes.subarray(0, IV), { authTagLength: TAG })
      decipher.setAuthTag(bytes.subarray(-TAG))
      const open = Buffer.concat([decipher.update(bytes.subarray(IV, -TAG)), decipher.final()])
      const [browser = '', address = '', purpose = ''] = open.subarray(ID + 8).toString().split('\n')
      return { id: open.subarray(0, ID).toString('hex'), askedAt: Number(open.readBigUInt64BE(ID)), browser, address: address || null, purpose }
    } catch {
      return null
    }
  }
  #inTime({ askedAt }: PhoneRequest, extra = 0): boolean {
    return askedAt + PHONE_REQUEST_TTL + extra > this.#now()
  }

  /** Ours, in time, and not decided yet. */
  read(request: string): PhoneRequest | null {
    const asked = this.#unseal(request)
    return asked && this.#inTime(asked) && !this.#decisions.has(asked.id) ? asked : null
  }

  /** Once per request, and only after a passkey was checked for it. False when the number is wrong: that ends it. */
  decide({ id }: PhoneRequest, number: number, by: Allowed): boolean {
    const now = this.#now()
    for (const [old, { until }] of this.#decisions) if (until <= now) this.#decisions.delete(old)
    const right = number === this.#numbers(id)[0]
    this.#decisions.set(id, { until: now + PHONE_REQUEST_TTL + COLLECT, allowedBy: right ? by : null })
    return right
  }

  /** For the computer. An answer is given out once, and only for what was asked. */
  collect(request: string, secret: string, purpose = ''): 'waiting' | 'over' | (Allowed & { asked: PhoneRequest }) {
    const asked = this.#unseal(request)
    if (!asked || !this.#inTime(asked, COLLECT) || idOf(secret).toString('hex') !== asked.id || asked.purpose !== purpose) return 'over'
    const decision = this.#decisions.get(asked.id)
    if (!decision) return this.#inTime(asked) ? 'waiting' : 'over'
    const { allowedBy } = decision
    decision.allowedBy = null
    return allowedBy ? { ...allowedBy, asked } : 'over'
  }
}

/** In words of our own, because a browser can say anything about itself. */
export function browserName(agent: string): string {
  const pick = (names: [RegExp, string][]) => names.find(([pattern]) => pattern.test(agent))?.[1]
  const browser = pick([[/Edg/, 'Edge'], [/OPR/, 'Opera'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']])
  const system = pick([[/iPhone/, 'an iPhone'], [/iPad/, 'an iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/CrOS/, 'a Chromebook'],
    [/Mac OS/, 'a Mac'], [/Linux/, 'Linux']])
  return `${browser ?? 'Unknown browser'} on ${system ?? 'an unknown device'}`
}
