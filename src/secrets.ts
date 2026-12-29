/**
 * The keys of a person: what each is called, where it may go, and the key itself, encrypted on disk.
 * All use of them goes through here, so that it can later also come from elsewhere, such as from
 * who shares a key. What encrypting is worth, and what not: docs/secrets.md.
 */
import { randomUUID } from 'node:crypto'
import type { Route } from './app.ts'
import { Hider, longEnough, SHORTEST } from './hiding.ts'
import { Refusal } from './refusal.ts'
import { sealed, secretOf, unsealed } from './sealed.ts'
import type { Store } from './store.ts'

export interface Limits {
  /** What the person calls it for. */
  about: string
  /** The addresses a request may go to: a name, and a port if it has one. */
  to: string[]
  /** How it goes along with a request: in this header, after these words. */
  header: string
  before: string
  /** A request may also change things, and not only read. */
  writes: boolean
  /** Commands may have it, in this variable. No limit holds for what those do with it. */
  runs: boolean
  variable: string
}
export interface Known extends Limits { id: string; name: string; changedAt: number; usedAt: number | null; usedFor: string | null; broken?: true }

const TABLE = `
  CREATE TABLE IF NOT EXISTS secrets (
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL, sealed TEXT NOT NULL, limits TEXT NOT NULL,
    made_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, used_at INTEGER, used_for TEXT,
    UNIQUE (person_id, name)
  ) STRICT;
`
export const NAME = /^[a-z][a-z0-9-]{0,39}$/
const LONGEST = 20_000
/** Bytes of an answer, which are looked through in one go. */
const MOST = 64 * 1024 * 1024
const MOST_ADDRESSES = 10
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
/** Refused and not cut: of a key that is cut nobody sees that it is one. */
const fits = (box: string, value: string, most: number) => {
  if (value.length > most) throw new Refusal(400, `At most ${most} signs in "${box}".`)
  return value
}
/** Only on this machine itself a request may go without encryption. */
const HERE = /^(localhost|127\.0\.0\.1)(:\d+)?$/
const PLACE = 'the page Keys of home base'

/** What a person filled in, or a refusal that says what is wrong with it. */
export function readLimits(given: any): Limits {
  const to = (Array.isArray(given?.to) ? given.to : []).map((each: unknown) => text(each).toLowerCase().replace(/^https:\/\//, '').replace(/\/.*$/, '').replace(/:443$/, '')).filter(Boolean)
  for (const each of to) if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(each)) throw new Refusal(400, `"${each}" is not an address. Use one like api.example.org`)
  if (to.length > MOST_ADDRESSES || to.some((each: string) => each.length > 100)) throw new Refusal(400, `At most ${MOST_ADDRESSES} addresses, of 100 signs each.`)
  const limits = {
    about: fits('What you use it for', text(given?.about), 200), to, header: fits('Header', text(given?.header), 60) || 'Authorization',
    before: fits('Before the key', typeof given?.before === 'string' ? given.before : 'Bearer ', 40),
    writes: given?.writes === true, runs: given?.runs === true, variable: fits('Variable for commands', text(given?.variable), 60),
  }
  if (!/^[\w-]+$/.test(limits.header) || /[^\x20-\x7e]/.test(limits.before) || /^(host|cookie|content-length|transfer-encoding|connection)$/i.test(limits.header)) throw new Refusal(400, 'This header is not possible.')
  if (limits.runs && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(limits.variable)) throw new Refusal(400, 'Give the variable in which commands expect the key, such as GH_TOKEN.')
  if (limits.runs && /^(PATH|HOME|SHELL|ENV|BASH_ENV|IFS|LD_.*|NODE_OPTIONS|HOME_BASE_.*|CLAUDE_.*)$/.test(limits.variable)) throw new Refusal(400, 'That variable already means something else.')
  if (!to.length && !limits.runs) throw new Refusal(400, 'Say where this key may be used: an address, or commands.')
  return limits
}

/** The name on the page of the first box, besides that for the key, in which a key stands. */
function readableWith(keys: Hider, name: string, { about, to, header, before, variable }: Limits): string | null {
  const boxes = { Name: [name], 'What you use it for': [about], 'Addresses it may go to': to, Header: [header], 'Before the key': [before], 'Variable for commands': [variable] }
  return Object.entries(boxes).find(([, words]) => words.some((each) => keys.finds(each)))?.[0] ?? null
}

export class Secrets {
  #store: Store
  #lock: Buffer
  #person: string
  #values = new Map<string, string>()
  /** Knows all of them, also right after one was added. */
  hider = new Hider([])
  /** Told the name of each key that is saved. */
  readonly saved = new Set<(name: string) => void>()

  constructor(store: Store, person = store.owner().id) {
    this.#store = store
    this.#person = person
    this.#lock = secretOf(store.folder)
    store.db.exec(TABLE)
    this.#read()
  }
  #rows(): Record<string, any>[] {
    return this.#store.db.prepare('SELECT * FROM secrets WHERE person_id = ? ORDER BY name').all(this.#person)
  }
  #read(): void {
    const rows = this.#rows()
    this.#values = new Map(rows.flatMap(({ id, sealed: given }) => {
      try { return [[id, unsealed(given, this.#lock).toString()]] } catch { return [] }
    }))
    this.hider = new Hider(rows.flatMap(({ id, name }) => this.#values.has(id) ? [{ name, value: this.#values.get(id)! }] : []))
  }

  list(): Known[] {
    return this.#rows().map(({ id, name, limits, changed_at: changedAt, used_at: usedAt, used_for: usedFor }) =>
      ({ ...JSON.parse(limits), id, name, changedAt, usedAt, usedFor, ...(!this.#values.has(id) && { broken: true as const }) }))
  }
  find(name: string): Known | null {
    return this.list().find((each) => each.name === name) ?? null
  }
  /** A new one, or a change of the one with this name. Without a value the key itself stays. Refuses what is not possible. */
  #ready(name: unknown, value: unknown, limits: Limits) {
    if (typeof name !== 'string' || !NAME.test(name)) throw new Refusal(400, 'Give it a short name of small letters, digits and -, such as hetzner.')
    const old = this.find(name)
    const key = typeof value === 'string' ? value.replaceAll('\r\n', '\n').trim() : ''
    if (!key && (!old || old.broken)) throw new Refusal(400, 'Fill in the key.')
    if (key && !longEnough(key)) throw new Refusal(400, `This is too short to be hidden from Claude: a key has to have at least ${SHORTEST} signs, not counting spaces and backslashes.`)
    if (key.length > LONGEST) throw new Refusal(400, 'This is too long for a key.')
    if (limits.to.length && /[^\x20-\x7e]/.test(key || this.#values.get(old!.id)!)) throw new Refusal(400, 'A key of several lines or with unusual signs cannot go along with a request. Leave the addresses empty.')
    // All but the key itself is kept as it is, and Claude can read most of it. Addresses are kept in small letters.
    const itself = key || this.#values.get(old!.id)!
    const inBoth = (values: string[]) => new Hider(values.flatMap((each) => [each, each.toLowerCase()]).map((value) => ({ name: '', value })))
    const box = readableWith(inBoth([itself, ...this.#values.values()]), name, limits)
    if (box) throw new Refusal(400, `A key, or a piece of one, stands in "${box}", where Claude could read it. Put it only in the box for the key.`)
    // The other way round: it was in a box of another before it was a key here.
    const own = inBoth([itself])
    for (const other of this.list()) {
      const there = other.id === old?.id ? null : readableWith(own, other.name, other)
      if (there) throw new Refusal(400, `This key, or a piece of it, stands in "${there}" of ${own.finds(other.name) ? 'another key' : `the key ${other.name}`}, where Claude could read it. Take it out there first.`)
    }
    return { old, key }
  }
  check(name: unknown, value: unknown, limits: Limits): void {
    this.#ready(name, value, limits)
  }
  save(name: string, value: unknown, limits: Limits): void {
    const { old, key } = this.#ready(name, value, limits)
    const now = this.#store.now()
    this.#store.transaction(() => {
      const { db } = this.#store
      if (!old) return db.prepare('INSERT INTO secrets VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)').run(randomUUID(), this.#person, name, sealed(Buffer.from(key), this.#lock), JSON.stringify(limits), now, now)
      db.prepare('UPDATE secrets SET limits = ?, changed_at = ? WHERE id = ?').run(JSON.stringify(limits), now, old.id)
      if (key) db.prepare('UPDATE secrets SET sealed = ? WHERE id = ?').run(sealed(Buffer.from(key), this.#lock), old.id)
    })
    this.#read()
    for (const tell of this.saved) tell(name)
  }
  delete(name: string): void {
    this.#store.db.prepare('DELETE FROM secrets WHERE person_id = ? AND name = ?').run(this.#person, name)
    this.#read()
  }
  #use(name: string, what: string): { known: Known; value: string } {
    const known = this.find(name)
    const names = this.list().map((each) => each.name).join(', ')
    if (!known) throw new Refusal(404, `There is no key called ${name}. ${names ? `There is: ${names}.` : 'There are none yet.'} Ask the person for it with: secrets ask ${NAME.test(name) ? name : '<name>'} --for "<what you need it for>"`)
    if (known.broken) throw new Refusal(409, `The key ${name} cannot be read any more. The person has to enter it again, on ${PLACE}.`)
    this.#store.db.prepare('UPDATE secrets SET used_at = ?, used_for = ? WHERE id = ?').run(this.#store.now(), this.hider.cleanText(what).slice(0, 200), known.id)
    return { known, value: this.#values.get(known.id)! }
  }

  /** For a command that gets it. */
  forCommand(name: string, what: string): { variable: string; value: string } {
    const found = this.find(name)
    if (found && !found.runs) throw new Refusal(403, `The key ${name} may not be used by commands. The person can allow that on ${PLACE}.${found.to.length ? ` For a web request: secrets request --with ${name} GET https://${found.to[0]}/...` : ''}`)
    const { known, value } = this.#use(name, what)
    return { variable: known.variable, value }
  }
  /** Sends a request with the key added, and never lets go of the key itself. */
  async request(name: string, { method, url, headers, body }: { method: string; url: string; headers: Record<string, unknown>; body?: Buffer }): Promise<{ got: Response; said: Buffer }> {
    const found = this.find(name)
    let to: URL
    try { to = new URL(url) } catch { throw new Refusal(400, `"${url}" is not an address.`) }
    if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method)) throw new Refusal(400, `${method} is not possible.`)
    if (found) {
      if (!found.to.includes(to.host)) throw new Refusal(403, `The key ${name} may not go to ${to.host}. ${found.to.length ? `It may go to: ${found.to.join(', ')}.` : 'It may only be used by commands.'} The person can change that on ${PLACE}.`)
      if (to.protocol !== 'https:' && !(to.protocol === 'http:' && HERE.test(to.host))) throw new Refusal(403, 'Keys only go to addresses that begin with https://.')
      if (to.username || to.password) throw new Refusal(400, 'Leave the name and password out of the address.')
      if (!/^(GET|HEAD)$/.test(method) && !found.writes) throw new Refusal(403, `The key ${name} may only be used to read (GET, HEAD). The person can change that on ${PLACE}.`)
    }
    const { known: { header, before }, value } = this.#use(name, `${method} ${to.host}${to.pathname}`)
    const all = new Headers()
    for (const [key, each] of Object.entries(headers)) if (!/^(host|content-length|transfer-encoding|connection)$/i.test(key)) all.set(key, String(each))
    // Last, so that nothing given takes its place.
    all.set(header, `${before}${value}`)
    // Not along to where an answer points: that can be anywhere.
    const got = await fetch(to, { method, headers: all, redirect: 'manual', signal: AbortSignal.timeout(60_000), ...(body?.length && { body: new Uint8Array(body) }) })
    const parts: Uint8Array[] = []
    let size = 0
    for await (const part of got.body ?? []) {
      size += part.length
      // Leaving the loop ends the connection.
      if (size > MOST) throw new Refusal(502, `The answer is larger than ${MOST / 1024 / 1024} MB, which is the most here. It was asked for, so what the request changes may have happened.`)
      parts.push(part)
    }
    return { got, said: Buffer.concat(parts) }
  }
}

/** For the page Keys. The key itself comes in here, and never goes out. */
export function keyRoutes(secrets: Secrets): Record<string, Route> {
  const nameOf = (body: Record<string, unknown>) => {
    if (typeof body.name !== 'string' || !secrets.find(body.name)) throw new Refusal(404, 'That key is not in your list any more.')
    return body.name
  }
  return {
    'GET /api/keys': { run: () => ({ keys: secrets.list() }) },
    'POST /api/keys/save': {
      log: 'saved a key',
      confirm: ({ name, value, limits }) => {
        const wanted = readLimits(limits)
        secrets.check(name, value, wanted)
        const [some, more] = [wanted.to.slice(0, 3).join(', '), wanted.to.length - 3]
        // What gives most away comes first.
        const may = [...(wanted.runs ? ['go to any command'] : []), ...(some ? [`${wanted.writes ? 'read and change' : 'read'} at ${some}${more > 0 ? ` and ${more} more` : ''}`] : [])]
        return `${secrets.find(String(name)) ? 'Change' : 'Save'} the key ${name}? It may ${may.join(' and ')}.`
      },
      run: ({ body: { name, value, limits } }) => secrets.save(String(name), value, readLimits(limits)),
    },
    'POST /api/keys/delete': { log: 'deleted a key', confirm: (body) => `Delete the key ${nameOf(body)}?`, run: ({ body }) => secrets.delete(nameOf(body)) },
  }
}
