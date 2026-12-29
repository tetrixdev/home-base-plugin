/**
 * Live connections between a section's page and the server (WebSockets). A page gets in with a
 * ticket that works once and for seconds, and stays in only as long as its session does.
 */
import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { explain } from './problems.ts'
import { Refusal } from './refusal.ts'
import type { Site } from './site.ts'
import type { Session, Store } from './store.ts'

export type Message = Record<string, unknown>
/** One open page, as the server's side of a section sees it. */
export interface Page {
  send(message: Message): void
  /** Sound, for a page that plays it. What a slow connection cannot take is left out: later it is of no use. */
  play(sound: Buffer): void
  /** Open, and allowed to be. */
  here(): boolean
  /** The device is still signed in, also when the page has closed or lost its connection. */
  allowed(): boolean
}
export interface Visit {
  /** Says whether a person did this, and not the page by itself: only that keeps a session alive. */
  receive(message: Message): boolean
  /** Bytes, for one that takes those too. */
  hear?(bytes: Buffer): void
  left(): void
}
/**
 * What answers a section's page. A way to talk to Claude is one of these plus the folder with
 * its page; signing in, tickets, reconnecting and closing are not its concern.
 */
export interface Live {
  visit(personId: string, page: Page): Visit
  /** A device may have been signed out or removed: nothing of it goes on. */
  recheck(): void
  /** Claude is at work, or waits for an answer: a restart now cuts something off. */
  busy?(): boolean
  /** Home base is stopping. */
  close(): Promise<void>
}
export interface LiveSection {
  id: string
  live: Live
  /** Of our own page around the frames, and not of a frame. */
  ours?: true
}

export const TICKET_TTL = 10_000
const MAX_TICKETS = 1000
const MAX_PAGES = 20
/** Room for the longest message of the chat, whatever its characters. */
const MAX_MESSAGE = 1024 * 1024
/** Bytes of sound that wait for a slow connection: 0.3 s. */
const MOST_SOUND = 14_400
const PROTOCOL = 'home-base'
/** Tells the page not to try again but to sign in. */
const SIGNED_OUT = 4401

interface Connection {
  socket: WebSocket
  session: Session
  section: LiveSection
  answered: boolean
}

export class LiveConnections {
  #site: Site
  #store: Store
  #sections: LiveSection[]
  #tickets = new Map<string, { session: Session; sectionId: string; until: number }>()
  #open = new Set<Connection>()
  #sockets = new WebSocketServer({
    noServer: true, clientTracking: false, maxPayload: MAX_MESSAGE, perMessageDeflate: false, handleProtocols: () => PROTOCOL,
  })
  #timers: NodeJS.Timeout[]

  constructor(site: Site, store: Store, sections: LiveSection[]) {
    this.#site = site
    this.#store = store
    this.#sections = sections
    // The reset command runs in another process, so what it ended is noticed by looking.
    this.#timers = [setInterval(() => this.closeEnded(), 1000), setInterval(() => this.#dropSilent(), 15_000)]
    for (const timer of this.#timers) timer.unref()
  }

  ticket(session: Session, sectionId: string): string {
    const now = this.#store.now()
    for (const [old, { until }] of this.#tickets) if (until <= now) this.#tickets.delete(old)
    if (this.#tickets.size >= MAX_TICKETS) throw new Refusal(429, 'Too many attempts. Please wait a moment.')
    const ticket = randomBytes(32).toString('base64url')
    this.#tickets.set(ticket, { session, sectionId, until: now + TICKET_TTL })
    return ticket
  }

  upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    socket.on('error', () => socket.destroy())
    const entry = this.#admitted(req)
    if (!entry) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    this.#sockets.handleUpgrade(req, socket, head, (open) => this.#connected(open, entry))
  }

  #admitted(req: IncomingMessage): { session: Session; section: LiveSection } | null {
    if (req.headers.host !== this.#site.host) return null
    const [protocol, ticket = ''] = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((part) => part.trim())
    if (protocol !== PROTOCOL) return null
    const asked = this.#tickets.get(ticket)
    this.#tickets.delete(ticket)
    if (!asked || asked.until <= this.#store.now() || req.url !== `/live/${asked.sectionId}`) return null
    const section = this.#sections.find(({ id }) => id === asked.sectionId)
    // Our sandboxed frames have no origin, which browsers send as "null". No website has that
    // on its own, but anyone can make a frame like it: the ticket is what lets a page in.
    if (!section || req.headers.origin !== (section.ours ? this.#site.origin : 'null') || !this.#mayStay(asked)) return null
    const mine = [...this.#open].filter(({ session }) => session.personId === asked.session.personId)
    return mine.length < MAX_PAGES ? { session: asked.session, section } : null
  }

  #mayStay({ session }: Pick<Connection, 'session'>): boolean {
    try {
      return this.#store.isSessionAlive(session.id)
    } catch (error) {
      // Cannot be looked up, so nobody is let in or stays in.
      this.#report(error)
      return false
    }
  }
  #report(error: unknown): void {
    console.error(explain(error, this.#store.folder) ?? error)
  }

  #connected(socket: WebSocket, { session, section }: Pick<Connection, 'session' | 'section'>): void {
    const connection: Connection = { socket, session, section, answered: true }
    this.#open.add(connection)
    const open = () => this.#open.has(connection) && socket.readyState === socket.OPEN
    const allowed = () => this.#mayStay(connection)
    const visit = section.live.visit(session.personId, {
      send: (message) => { if (open()) socket.send(JSON.stringify(message)) },
      play: (sound) => { if (open() && socket.bufferedAmount < MOST_SOUND) socket.send(sound) },
      here: () => open() && allowed(),
      allowed,
    })
    socket.on('pong', () => { connection.answered = true })
    socket.on('error', () => socket.terminate())
    socket.on('close', () => { this.#open.delete(connection); visit.left() })
    socket.on('message', (data, binary) => {
      // Asked again for every message, so nothing gets through after the session has ended.
      if (!this.#mayStay(connection)) return this.#end(connection)
      if (binary) return visit.hear ? visit.hear(data as Buffer) : socket.terminate()
      let message: Message
      try {
        message = JSON.parse(String(data))
        if (!message || typeof message !== 'object') throw new Error()
      } catch {
        return socket.terminate()
      }
      // Only a sign that the page is still there.
      if (message.type === 'alive') return socket.send('{"type":"alive"}')
      try {
        if (visit.receive(message)) this.#store.touchSession(session.id)
      } catch (error) {
        this.#report(error)
        socket.terminate()
      }
    })
  }

  #end(connection: Connection): void {
    // From here on nothing is sent or accepted, even if the other side ignores the goodbye.
    this.#open.delete(connection)
    connection.socket.removeAllListeners('message')
    connection.socket.close(SIGNED_OUT)
    setTimeout(() => connection.socket.terminate(), 1000).unref()
  }

  /** Closes every connection whose session is gone, and stops what else such a device left. */
  closeEnded(): void {
    for (const connection of this.#open) if (!this.#mayStay(connection)) this.#end(connection)
    for (const { live } of this.#sections) live.recheck()
  }

  #dropSilent(): void {
    for (const connection of this.#open) {
      if (!connection.answered) { connection.socket.terminate(); continue }
      connection.answered = false
      connection.socket.ping()
    }
  }

  async close(): Promise<void> {
    for (const timer of this.#timers) clearInterval(timer)
    this.#tickets.clear()
    for (const { socket } of this.#open) socket.terminate()
    await Promise.all(this.#sections.map(({ live }) => live.close()))
  }
}
