/** Turns requests into answers. Every request passes the same numbered checks in `handle`. */
import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import type { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { group, Limits } from './limits.ts'
import { LiveConnections, type Live, type LiveSection } from './live.ts'
import { HTML, NEVER, PageFiles } from './page-files.ts'
import { browserName } from './phone-requests.ts'
import { explain } from './problems.ts'
import { Refusal } from './refusal.ts'
import { passkeysElsewhere } from './settings.ts'
import { DEVICE_LINK_TTL, SignIn, WAITING } from './signin.ts'
import type { Site } from './site.ts'
import { SESSION_MAX, type Session, type SessionSecrets, type Store } from './store.ts'

export interface Section {
  id: string
  title: string
  /**
   * The folder with its page (index.html) and that page's script.js. It is shown in a
   * sandboxed frame: it cannot read the session, the storage or the page around it, and
   * its requests to us count as coming from another website.
   */
  frame: URL
  /** Other files its page loads, by the name it uses for them. */
  files?: Record<string, URL>
  /** What answers the page over a live connection. */
  live: Live
  /** What the page around it can ask for it. */
  routes?: Record<string, Route>
  /** What the page around it does for it over a live connection of its own. */
  helpers?: LiveSection[]
}
export interface Content {
  sections: Section[]
  /** What belongs to no section. */
  routes?: Record<string, Route>
  /** Something the owner should know, shown under Devices. */
  hint?: string
  /** Something that does not work now, shown on every page. */
  notice?: () => string | null
  /** The section to use as long as that is so. */
  instead?: () => string | null
  /** Small pages: how many there are. Without it, there is no place for them. */
  pages?: () => Promise<number>
}

/** An answer that is a file. */
export class FileAnswer {
  readonly path: string
  readonly size: number
  /** What its bytes go through first, if anything. */
  readonly through: Transform[]
  constructor(path: string, size: number, ...through: Transform[]) {
    this.path = path
    this.size = size
    this.through = through
  }
}

interface Call {
  body: Record<string, unknown>
  /** Instead of the body, on routes marked bytes. */
  bytes: Buffer
  query: URLSearchParams
  /** The address of who asks, or null. */
  client: string | null
  /** What browser asks, in our own words. */
  browser: string
  /** Always present, except on routes marked open. */
  session: Session
  signIn(secrets: SessionSecrets): { key: string }
  signOut(): void
}
export interface Route {
  /** Reachable without being signed in. Everything else is refused before the handler runs. */
  open?: true
  /** A page asks this by itself as well, so it says nothing of a person and does not keep the session. */
  byItself?: true
  /** Its body is a piece of a file, not JSON. */
  bytes?: true
  /**
   * How an attempt without a session is counted. "free": it costs no more than a page does.
   * Otherwise the passkey or link it shows, if that exists; null counts it for the client's address.
   */
  counted?: 'free' | ((body: Record<string, unknown>) => string | null)
  /** What the log says when it is done. Never anything a person or browser sent. */
  log?: string | ((answer: any) => string | false)
  /**
   * Only with a passkey, here or on a phone, for exactly what is asked. This gives the question that the person
   * says yes to, and refuses what is not possible, before anybody is asked. Adds two routes: `/confirm` and `/phone`.
   */
  confirm?: (body: Record<string, unknown>) => string
  run(call: Call): unknown
}

const MAX_REFUSALS = 30
const MAX_BODY = 64 * 1024
/** Below the 1 MB that nginx lets through if it is not told otherwise. */
const MAX_PIECE = 512 * 1024
const NOTHING = Buffer.alloc(0)
const text = (value: unknown) => (typeof value === 'string' ? value : '')

export function createApp(site: Site, store: Store, content: Content, log: (line: string) => void = () => {}) {
  const rules = new SignIn(store, site)
  const helpers = content.sections.flatMap(({ helpers = [] }) => helpers)
  const live = new LiveConnections(site, store, [...content.sections, ...helpers])
  const files = new PageFiles(site, content)
  const limits = new Limits(store.now)
  const refusals = new Map<string, number>()
  const bySetupLink = ({ link }: Record<string, unknown>) => (rules.isSetupLink(text(link)) ? `link ${text(link)}` : null)
  const byDeviceLink = ({ link }: Record<string, unknown>) => (rules.isDeviceLink(text(link)) ? `link ${text(link)}` : null)
  const forPhone = (asked: ReturnType<SignIn['phoneStart']>) => ({ ...asked, link: `${site.origin}/#allow=${asked.request}` })
  const routes: Map<string, Route> = new Map<string, Route>(Object.entries<Route>({
    // Told to everyone, because the first screen needs it.
    'GET /api/state': {
      open: true,
      run: () => ({
        localOnly: site.localOnly,
        // Strangers on the internet are not told whether someone is home yet.
        ...(site.localOnly && { empty: store.passkeys(store.owner().id).length === 0 }),
        // The passkeys are for another name, so the button to sign in cannot work.
        ...(site.localOnly && passkeysElsewhere(store, store.owner().id, site) && { moved: true }),
      }),
    },
    'POST /api/setup/check': { open: true, counted: bySetupLink, run: ({ body }) => ({ works: rules.isSetupLink(text(body.link)) }) },
    'POST /api/setup/options': { open: true, counted: bySetupLink, run: ({ body }) => rules.setupOptions(text(body.link)) },
    'POST /api/setup': {
      open: true, counted: bySetupLink, log: 'set up the first passkey',
      run: async ({ body, signIn }) => signIn(await rules.setup(text(body.link), body.passkey, text(body.name))),
    },
    'POST /api/login/options': { open: true, counted: 'free', run: () => rules.loginOptions() },
    'POST /api/login': { open: true, counted: ({ passkey }) => rules.knownPasskey(passkey), log: 'signed in', run: async ({ body, signIn }) => signIn(await rules.login(body.passkey)) },
    'POST /api/logout': { log: 'signed out', run: ({ session, signOut }) => { store.endSession(session.id); signOut() } },
    'GET /api/me': {
      run: async ({ session, client }) => ({
        localOnly: site.localOnly,
        ...(client && { address: client }),
        sections: content.sections.map(({ id, title }) => ({ id, title, frame: files.frame(id) })),
        devices: store.passkeys(session.personId).map(({ id, name, createdAt }) =>
          ({ id, name, createdAt, current: id === session.passkeyId })),
        computers: store.phoneSessions(session),
        keys: routes.has('GET /api/keys'),
        ...(content.pages && { pages: await content.pages() }),
        ...(content.hint && { hint: content.hint }),
        notice: content.notice?.() ?? null,
        ...(content.instead?.() && { instead: content.instead() }),
      }),
    },
    'POST /api/devices/add/confirm': { run: ({ session }) => rules.confirmAddOptions(session) },
    'POST /api/devices/add/options': { run: ({ session, body }) => rules.addOptions(session, body.confirmation) },
    'POST /api/devices/add': {
      log: 'added a device',
      run: async ({ session, body, signIn }) => {
        const secrets = await rules.add(session, body.passkey, text(body.name))
        return secrets ? signIn(secrets) : {}
      },
    },
    'POST /api/devices/remove/confirm': { run: ({ session, body }) => rules.confirmRemoveOptions(session, text(body.id)) },
    'POST /api/devices/remove': { log: (answer) => answer !== WAITING && 'removed a device', run: ({ session, body }) => rules.remove(session, text(body.id), body.confirmation) },
    'POST /api/devices/computers/end': { log: 'ended a sign-in through a phone', run: ({ session, body }) => store.endPhoneSession(session.personId, text(body.id)) },
    // For another device: a link that works once. It would be of no use at localhost, which is somewhere else there.
    ...(!site.localOnly && {
      'POST /api/devices/link/confirm': { run: ({ session }) => rules.confirmLinkOptions(session) },
      'POST /api/devices/link': {
        log: (answer) => answer !== WAITING && 'made a link for another device',
        run: async ({ session, body }) => {
          const secret = await rules.deviceLink(session, body.confirmation)
          if (secret === WAITING) return WAITING
          const link = `${site.origin}/#add=${secret}`
          return { link, minutes: DEVICE_LINK_TTL / 60_000 }
        },
      },
      'POST /api/devices/link/drop': { run: ({ session }) => rules.dropDeviceLink(session) },
      'POST /api/devices/join/options': { open: true, counted: byDeviceLink, run: ({ body }) => rules.joinOptions(text(body.link)) },
      'POST /api/devices/join': {
        open: true, counted: byDeviceLink, log: 'added a device with a link',
        run: async ({ body, signIn }) => signIn(await rules.join(text(body.link), body.passkey, text(body.name))),
      },
      // A computer that is signed in by a phone: it starts and collects, the phone looks and allows.
      // Only a passkey decides anything, so only that is counted. The rest costs no more than a page, remembers
      // nothing and has nothing to guess. The page draws the QR code itself, because that is dear work.
      'POST /api/phone/start': {
        open: true, counted: 'free',
        run: ({ browser, client }) => forPhone(rules.phoneStart(browser, client)),
      },
      // The same for one change, asked by who is signed in. Its answer is collected by the change itself.
      'POST /api/devices/phone': { run: ({ session, browser, client, body }) => forPhone(rules.phoneConfirm(session, browser, client, text(body.change), text(body.id))) },
      'POST /api/phone/collect': {
        open: true, counted: 'free',
        log: ({ key }) => key !== undefined && 'signed in through a phone',
        run: ({ body, signIn }) => {
          const secrets = rules.phoneCollect(text(body.request), text(body.secret))
          return secrets ? signIn(secrets) : {}
        },
      },
      'POST /api/phone/look': { open: true, counted: 'free', run: ({ body }) => rules.phoneLook(text(body.request)) },
      'POST /api/phone/options': { open: true, counted: 'free', run: ({ body }) => rules.phoneOptions(text(body.request), Number(body.number)) },
      'POST /api/phone/allow': {
        open: true, counted: ({ passkey }) => rules.knownPasskey(passkey), log: ({ changes }) => changes ? 'confirmed a change with a phone' : 'let a computer in with a phone',
        run: async ({ body, signIn }) => {
          const secrets = await rules.phoneAllow(text(body.request), Number(body.number), body.passkey, body.stay === true)
          return secrets === 'change' ? { changes: true } : secrets ? signIn(secrets) : {}
        },
      },
    } satisfies Record<string, Route>),
  }))
  // To check after installing: is it the visitor's own address that arrives here? Tells only the asker.
  if (site.clientHeader) routes.set('GET /api/address', { open: true, run: ({ client }) => ({ address: client }) })
  for (const { routes: more = {} } of [...content.sections, content]) {
    for (const [name, route] of Object.entries(more)) {
      const { confirm, log, run } = route
      if (!confirm) { routes.set(name, route); continue }
      const act = ({ confirmation: _, ...body }: Record<string, unknown>) => ({ words: confirm(body), exactly: JSON.stringify([name, body]) })
      routes.set(`${name}/confirm`, { run: ({ session, body }) => rules.actOptions(session, act(body)) })
      if (!site.localOnly) routes.set(`${name}/phone`, { run: ({ session, browser, client, body }) => forPhone(rules.actByPhone(session, browser, client, act(body))) })
      routes.set(name, {
        log: (answer) => answer !== WAITING && (typeof log === 'function' ? log(answer) : log ?? false),
        run: async (call) => await rules.confirmAct(call.session, act(call.body), call.body.confirmation) ?? run(call),
      })
    }
  }
  // The page around the frame asks for it and passes it in: the frame itself is nobody to us.
  for (const { id } of [...content.sections, ...helpers]) routes.set(`POST /api/sections/${id}/ticket`, { byItself: true, run: ({ session }) => ({ ticket: live.ticket(session, id), files: files.at }) })

  const cookie = (value: string, seconds: number) =>
    `${site.cookie.name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${site.cookie.secure ? '; Secure' : ''}`

  let warned = false
  /** Who is asking, as our own proxy says. Null when it does not say, or when we have no proxy. */
  function clientOf(req: IncomingMessage): string | null {
    const said = site.clientHeader && text(req.headers[site.clientHeader])
    if (said && isIP(said) && !said.includes('%')) return said
    if (site.clientHeader && !warned) {
      warned = true
      log('The proxy does not say who the client is. Everyone now shares one limit on signing in. It needs the line: proxy_set_header X-Real-IP $remote_addr;')
    }
    return null
  }
  /** Per client one line a minute, and one when it has to wait. Thirty in all, so that nobody can fill the log. */
  function logRefusal(client: string, { status, message }: Refusal): void {
    const now = store.now()
    const key = `${group(client)}${status === 429 ? ' waits' : ''}`
    for (const [old, until] of refusals) if (until <= now) refusals.delete(old)
    if (refusals.has(key) || refusals.size > MAX_REFUSALS) return
    refusals.set(key, now + 60_000)
    if (refusals.size > MAX_REFUSALS) return log('Many more were refused. Not all of them are shown.')
    log(`${client} was refused: ${message}`)
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (!site.localOnly) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000')
      res.setHeader('Permissions-Policy', NEVER)
      res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    }
    let route: Route | undefined
    const address = clientOf(req)
    const client = address ?? 'unknown client'
    try {
      // 1. Only our own name: stops a foreign name that was pointed at this computer.
      if (req.headers.host !== site.host) {
        // To the internet we do not tell what else is here.
        if (!site.localOnly) throw new Refusal(421, 'Not available here.')
        if (req.method === 'GET' && req.headers.accept?.includes('text/html')) return pointer(res, site)
        throw new Refusal(421, `Please open ${site.origin} instead.`)
      }
      const [path = '', query] = (req.url ?? '').split('?')
      const method = req.method ?? ''

      // 2. Changes only from our own page, port included. Another localhost port is another website.
      if (method !== 'GET' && method !== 'POST') throw new Refusal(405, 'Not possible.')
      if (method === 'POST') {
        const from = req.headers['sec-fetch-site']
        if (req.headers.origin !== site.origin || (from !== undefined && from !== 'same-origin'))
          throw new Refusal(403, 'This request came from another website.')
        const type = routes.get(`POST ${path}`)?.bytes ? 'application/octet-stream' : 'application/json'
        if (req.headers['content-type'] !== type) throw new Refusal(415, 'Not possible.')
      }

      if (method === 'GET' && await files.send(path, req, res)) return
      route = routes.get(`${method} ${path}`)
      if (!route) throw new Refusal(404, 'Not found.')

      // 3. Signed in, unless the route is marked open. Only our own two secrets count; headers in
      // which a proxy names a person are never read.
      const key = text(req.headers['x-home-base-key'])
      const session = route.open ? null : cookieValues(req, site.cookie.name)
        .map((cookie) => store.findSession({ cookie, key })).find((found) => found !== null)
      if (!route.open && !session) throw new Refusal(401, 'Please sign in.')
      if (session && !route.byItself) store.touchSession(session.id)

      const bytes = method === 'POST' ? await readBody(req, route.bytes ? MAX_PIECE : MAX_BODY) : NOTHING
      const body = method === 'POST' && !route.bytes ? asJson(bytes) : {}
      if (site.clientHeader && route.open && method === 'POST' && route.counted !== 'free' &&
        !limits.allow(route.counted?.(body) ?? group(client)))
        throw new Refusal(429, 'Too many attempts. Please wait a minute.')

      const answer = await route.run({
        body,
        bytes,
        query: new URLSearchParams(query),
        client: address,
        browser: browserName(text(req.headers['user-agent'])),
        session: session!,
        signIn: (secrets) => {
          res.setHeader('Set-Cookie', cookie(secrets.cookie, SESSION_MAX / 1000))
          return { key: secrets.key }
        },
        signOut: () => res.setHeader('Set-Cookie', cookie('', 0)),
      })
      // Signing out or removing a device may just have ended other sessions too.
      if (method === 'POST') live.closeEnded()
      const done = typeof route.log === 'function' ? route.log(answer) : route.log
      if (done) log(`${client} ${done}`)
      if (answer instanceof FileAnswer || Buffer.isBuffer(answer)) await sendFile(res, answer)
      else json(res, 200, answer ?? {})
    } catch (error) {
      // The other side went away halfway, as phones do. Nobody is there to answer, and nothing is wrong here.
      if (req.destroyed && !req.complete) return
      if (!(error instanceof Refusal)) console.error(explain(error, store.folder) ?? error)
      const refusal = error instanceof Refusal ? error : new Refusal(500, 'Something went wrong on the server.')
      if (route?.open) logRefusal(client, refusal)
      if (res.headersSent) res.destroy()
      else json(res, refusal.status, { error: refusal.message })
    }
  }
  return { handle, upgrade: live.upgrade, busy: () => content.sections.some((section) => section.live.busy?.()), close: () => live.close() }
}

function json(res: ServerResponse, status: number, value: unknown): void {
  // An unread request body must not be taken for the next request.
  if (!res.req.complete) res.setHeader('Connection', 'close')
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
}

/** Never as what it is: whatever is in a file, a browser that opens this address by itself only saves it. */
async function sendFile(res: ServerResponse, answer: FileAnswer | Buffer): Promise<void> {
  const size = answer instanceof FileAnswer ? answer.size : answer.length
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Content-Length': size })
  if (answer instanceof FileAnswer) await pipeline([createReadStream(answer.path), ...answer.through, res]).catch(() => { /* the page went away */ })
  else res.end(answer)
}

/** For a person who opened another address of this computer, such as 127.0.0.1. */
function pointer(res: ServerResponse, site: Site): void {
  res.writeHead(421, { 'Content-Type': HTML, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" })
    .end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Home base</title>
<h1>Home base has another address</h1><p>Please open <a href="${site.origin}/">${site.origin}</a> instead.</p></html>`)
}

/**
 * All of them: another page on localhost can add a cookie with our name, and the browser may send
 * that one first. A value only counts together with the key of the same session.
 */
function cookieValues(req: IncomingMessage, name: string): string[] {
  return (req.headers.cookie ?? '').split(';').map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`)).map((part) => part.slice(name.length + 1))
}

async function readBody(req: IncomingMessage, most: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > most) throw new Refusal(413, 'Too much data.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
function asJson(bytes: Buffer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(bytes.toString())
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* refused below */ }
  throw new Refusal(400, 'Not possible.')
}
