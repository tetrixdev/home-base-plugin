/** What the tests share. */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { createApp } from '../src/app.ts'
import { sections } from '../src/sections.ts'
import { localhostPort } from '../src/listen.ts'
import { Door } from '../src/door.ts'
import { keyRoutes, Secrets } from '../src/secrets.ts'
import { localSite, publicSite } from '../src/site.ts'
import { Store } from '../src/store.ts'
import type { Route, Section } from '../src/app.ts'

export function tempFolder(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), 'home-base-test-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

export const FAKE_CLAUDE = fileURLToPath(new URL('fake-claude', import.meta.url))

/** A running home base on a free port, with a clock the test can move. */
export async function start(t: TestContext, { claude = FAKE_CLAUDE, place = tempFolder(t), origin = '', chat = false, env: extra = {}, port = 0, change = (all: Section[]) => all, log = (_: string) => {}, notice = (): string | null => null, routes = {} as Record<string, Route> } = {}) {
  const clock = { ahead: 0 }
  const folder = join(place, 'data')
  const userHome = join(place, 'user')
  mkdirSync(userHome, { recursive: true })
  const env = { ...process.env, HOME: userHome, PATH: `${claude}:${dirname(process.execPath)}:/usr/bin:/bin`, ...extra }
  const store = new Store(folder, () => Date.now() + clock.ahead)
  const listener = await localhostPort(port)
  // With an address: what a proxy would pass on, without a proxy.
  const site = origin ? publicSite(origin) : localSite(listener.port)
  const secrets = new Secrets(store)
  const door = await Door.open(secrets)
  const app = createApp(site, store, { sections: change(sections(store, { env, umask: 0o022, door }, chat)), routes: { ...keyRoutes(secrets), ...routes }, notice }, log)
  listener.serve(app)
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await Promise.all([app.close(), listener.close()])
    await door.close()
    store.close()
  }
  t.after(stop)
  const owner = store.owner()
  /** What the stand-in for claude was started with. */
  const starts = (): any[] => {
    try { return readFileSync(join(userHome, 'starts.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) } catch { return [] }
  }
  return { secrets, door, place, site, port: listener.port, store, clock, folder, userHome, env, starts, stop, owner, newLink: () => store.newLink(owner.id) }
}
/** The address of the page of a section, which names the version of its files. */
export async function frameOf(browser: Browser, id: string): Promise<string> {
  const page = (await browser.get('/')).bytes.toString()
  return `${/"(\/v\/[\w-]+\/)app\.js"/.exec(page)![1]}frames/${id}/`
}
export type Home = Awaited<ReturnType<typeof start>>

export interface Answer { status: number; body: any; bytes: Buffer; headers: Record<string, any> }

/** Sends exactly these headers, which fetch() would not allow. */
export function send(port: number, method: string, path: string, headers: Record<string, string>, body?: string | Buffer): Promise<Answer> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
        const raw = Buffer.concat(chunks).toString()
        let value: any = raw
        try { value = JSON.parse(raw) } catch { /* not JSON */ }
        done({ status: res.statusCode!, body: value, bytes: Buffer.concat(chunks), headers: res.headers })
      })
    })
    req.on('error', fail)
    req.end(body)
  })
}

/** Behaves like our page in one browser: keeps the cookie and the key. */
export class Browser {
  home: Home
  cookie = ''
  key = ''
  constructor(home: Home) {
    this.home = home
  }
  get port() {
    return this.home.port ?? Number(this.home.site.host.split(':')[1])
  }
  headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Host: this.home.site.host, Cookie: this.cookie, 'X-Home-Base-Key': this.key, ...extra }
  }
  get(path: string, extra = {}): Promise<Answer> {
    return send(this.port, 'GET', path, this.headers(extra))
  }
  async post(path: string, body: unknown = {}, extra = {}): Promise<Answer> {
    const answer = await send(this.port, 'POST', path,
      this.headers({ Origin: this.home.site.origin, 'Content-Type': 'application/json', ...extra }), JSON.stringify(body))
    const cookie = answer.headers['set-cookie']?.[0]
    if (cookie) this.cookie = cookie.split(';')[0]
    if (answer.body?.key) this.key = answer.body.key
    return answer
  }

  async setUp(link: string, device: SoftPasskey, name = 'Laptop'): Promise<Answer> {
    const options = await this.post('/api/setup/options', { link })
    if (options.status !== 200) return options
    return this.post('/api/setup', { link, name, passkey: device.create(options.body, this.home.site.origin) })
  }
  async signIn(device: SoftPasskey): Promise<Answer> {
    const options = await this.post('/api/login/options')
    return this.post('/api/login', { passkey: device.use(options.body, this.home.site.origin) })
  }
  async addDevice(existing: SoftPasskey, added: SoftPasskey, name = 'Phone'): Promise<Answer> {
    const asked = await this.post('/api/devices/add/confirm')
    if (asked.status !== 200) return asked
    const options = await this.post('/api/devices/add/options', { confirmation: existing.use(asked.body, this.home.site.origin) })
    if (options.status !== 200) return options
    return this.post('/api/devices/add', { name, passkey: added.create(options.body, this.home.site.origin) })
  }
  async removeDevice(id: string, existing: SoftPasskey): Promise<Answer> {
    const asked = await this.post('/api/devices/remove/confirm', { id })
    if (asked.status !== 200) return asked
    return this.post('/api/devices/remove', { id, confirmation: existing.use(asked.body, this.home.site.origin) })
  }
  async devices(): Promise<{ id: string; name: string; current: boolean }[]> {
    return (await this.get('/api/me')).body.devices
  }
}

export async function setUpHome(t: TestContext, options?: Parameters<typeof start>[1]) {
  const home = await start(t, options)
  const browser = new Browser(home)
  const laptop = new SoftPasskey()
  const answer = await browser.setUp(home.newLink(), laptop)
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body))
  return { home, browser, laptop }
}

/** Resolves when `check` gives something truthy; tests wait for what they need and not for a time. */
export async function until<T>(check: () => T | Promise<T>, what = String(check), limit = 5000): Promise<NonNullable<T>> {
  const end = Date.now() + limit
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`Not within ${limit} ms: ${what}`)
    await new Promise((next) => setTimeout(next, 10))
  }
}

/** The terminal page without a screen: keeps all output as text. */
export class LivePage {
  socket: WebSocket
  state: any = null
  output = ''
  copies: any[] = []
  messages: any[] = []
  closed: number | null = null
  refused = false
  /** Whether it reports output as shown, like the page does. */
  keepsUp = true
  constructor(socket: WebSocket) {
    this.socket = socket
    socket.on('error', () => { this.refused = true })
    socket.on('close', (code) => { this.closed = code })
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw))
      this.messages.push(message)
      if (message.type === 'state') this.state = message
      if (message.type === 'screen') { this.copies.push(message); this.output = message.data }
      if (message.type === 'output') this.output += message.data.replace(/\x1b\]7501;[^\x1b]*\x1b\\/g, '')
      if (message.type === 'screen' || message.type === 'output') if (this.keepsUp) this.tell({ type: 'shown', bytes: message.data.length })
    })
  }
  static async open(browser: Browser, { ticket, ...options }: Parameters<typeof LivePage.raw>[2] & { ticket?: string } = {}): Promise<LivePage> {
    ticket ??= (await browser.post('/api/sections/terminal/ticket')).body.ticket as string
    const page = LivePage.raw(browser.home, ticket, options)
    await until(() => page.state || page.closed !== null, 'the page is let in or refused')
    return page
  }
  static raw(home: Home, ticket: string, { origin = 'null', host = home.site.host, path = '/live/terminal' }: { origin?: string; host?: string; path?: string } = {}) {
    return new LivePage(new WebSocket(`ws://127.0.0.1:${home.port ?? home.site.host.split(':')[1]}${path}`, ['home-base', ticket], { headers: { Origin: origin, Host: host } }))
  }
  tell(message: object) {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message))
  }
  async start(extra: object = {}) {
    await until(() => this.state.installed)
    this.tell({ type: 'start', run: this.state.run, ...extra })
    await this.sees('> ')
  }
  say(data: string) { this.tell({ type: 'say', run: this.state.run, data, id: 1 }) }
  input(data: string) { this.tell({ type: 'input', run: this.state.run, data }) }
  sees(text: string, limit?: number) { return until(() => this.output.includes(text), `"${text}" on the screen`, limit) }
  status(status: string, limit?: number) { return until(() => this.state?.status === status, `status ${status}`, limit) }
}

// --- a passkey device in software, that can also be told to lie ---

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest()

/** Just enough CBOR: small integers, text, bytes and maps. */
function cbor(value: number | string | Uint8Array | Map<any, any>): Buffer {
  const head = (type: number, n: number) =>
    n < 24 ? Buffer.from([type << 5 | n]) : n < 256 ? Buffer.from([type << 5 | 24, n]) : Buffer.from([type << 5 | 25, n >> 8, n & 255])
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)])
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])])
  return Buffer.concat([head(2, value.length), value])
}

export interface Lies { origin?: string; rpId?: string; verified?: boolean; challenge?: string; type?: string }

export class SoftPasskey {
  id = randomBytes(32)
  #private: KeyObject
  #public: KeyObject
  #counter = 0
  constructor() {
    ({ privateKey: this.#private, publicKey: this.#public } = generateKeyPairSync('ec', { namedCurve: 'P-256' }))
  }

  #client(type: string, challenge: string, origin: string, lies: Lies): Buffer {
    return Buffer.from(JSON.stringify({
      type: lies.type ?? type, challenge: lies.challenge ?? challenge, origin: lies.origin ?? origin, crossOrigin: false,
    }))
  }
  #authData(rpId: string, lies: Lies, extra = Buffer.alloc(0)): Buffer {
    const flags = 0x01 | (lies.verified === false ? 0 : 0x04) | (extra.length ? 0x40 : 0)
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(++this.#counter)
    return Buffer.concat([sha256(lies.rpId ?? rpId), Buffer.from([flags]), counter, extra])
  }

  create(options: any, origin: string, lies: Lies = {}): unknown {
    const { x, y } = this.#public.export({ format: 'jwk' })
    const key = cbor(new Map<any, any>([[1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(x!, 'base64url')], [-3, Buffer.from(y!, 'base64url')]]))
    const extra = Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, key])
    const attestationObject = cbor(new Map<any, any>([
      ['fmt', 'none'], ['attStmt', new Map()], ['authData', this.#authData(options.rp.id, lies, extra)]]))
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.#client('webauthn.create', options.challenge, origin, lies)),
        attestationObject: b64(attestationObject), transports: ['internal'],
      },
    }
  }

  use(options: any, origin: string, lies: Lies = {}): unknown {
    const client = this.#client('webauthn.get', options.challenge, origin, lies)
    const authData = this.#authData(options.rpId, lies)
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {},
      response: {
        clientDataJSON: b64(client), authenticatorData: b64(authData),
        signature: b64(sign('sha256', Buffer.concat([authData, sha256(client)]), this.#private)),
      },
    }
  }
}
