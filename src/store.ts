/** What is kept on disk: the owner, their passkeys, sessions and setup links. One SQLite file. */
import { chmodSync, existsSync, linkSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Credential } from './passkeys.ts'
import { damaged, emptied } from './problems.ts'

export interface Person {
  id: string
  name: string
  /** Random, given to authenticators instead of anything about the person. */
  handle: Uint8Array
  /** When this person first set up a passkey. From then on there may be data to protect. */
  setUpAt: number | null
}
export interface Passkey extends Credential {
  id: string
  personId: string
  name: string
  createdAt: number
  lastUsedAt: number | null
}
/**
 * A session needs two secrets. The cookie is out of reach of scripts, but goes to every
 * program on localhost whatever its port. The key is kept by the page, which only our exact
 * address can read, but scripts can. Neither is enough alone.
 */
export interface SessionSecrets {
  cookie: string
  key: string
}
export interface Session {
  id: string
  personId: string
  passkeyId: string
}

/** A computer without a passkey of its own, signed in by a phone. */
export interface PhoneSession {
  id: string
  browser: string
  address: string | null
  startedAt: number
  /** The passkey that let it in. */
  by: string
  current: boolean
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
export const LINK_TTL = 30 * MINUTE
export const SESSION_IDLE = 1 * DAY
export const SESSION_MAX = 7 * DAY

/** Secrets are only stored like this. They are long and random, so a plain hash is enough. */
export const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')
const newSecret = () => randomBytes(32).toString('base64url')

const SCHEMA = `
  CREATE TABLE people (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, handle BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL, set_up_at INTEGER
  ) STRICT;
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    credential_id TEXT NOT NULL UNIQUE, public_key BLOB NOT NULL, counter INTEGER NOT NULL,
    transports TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER
  ) STRICT;
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, key_hash TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    passkey_id TEXT NOT NULL REFERENCES passkeys(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE links (
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL UNIQUE REFERENCES people(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE notes (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`

/** Came later. A table beside the rest, so an older version can still use the same file. */
const PHONE_SESSIONS = `
  CREATE TABLE IF NOT EXISTS phone_sessions (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    browser TEXT NOT NULL, address TEXT
  ) STRICT;
`

type Row = Record<string, any>
const toPerson = (r: Row): Person => ({ id: r.id, name: r.name, handle: r.handle, setUpAt: r.set_up_at })
const toPasskey = (r: Row): Passkey => ({
  id: r.id, personId: r.person_id, credentialId: r.credential_id, publicKey: r.public_key,
  counter: r.counter, transports: JSON.parse(r.transports), name: r.name,
  createdAt: r.created_at, lastUsedAt: r.last_used_at,
})

export class Store {
  readonly db: DatabaseSync
  readonly now: () => number
  readonly folder: string

  constructor(folder: string, now: () => number = Date.now) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const file = join(folder, 'home-base.sqlite')
    this.folder = folder
    this.now = now
    // SQLite keeps this next to a data file in use, so without a data file something went wrong.
    // Looked at first, because someone else may be creating both right now.
    const wasInUse = existsSync(`${file}-wal`)
    if (existsSync(file)) {
      if (statSync(file).size === 0) throw emptied(file)
    } else {
      if (wasInUse) throw emptied(file)
      // Made under another name and only then put in place, so a data file is always complete.
      const fresh = `${file}.new-${process.pid}`
      rmSync(fresh, { force: true })
      try {
        this.db = new DatabaseSync(fresh, { enableForeignKeyConstraints: true })
        try {
          this.transaction(() => {
            this.db.exec(SCHEMA)
            this.addPerson('Owner')
            this.db.exec('PRAGMA user_version = 1')
          })
        } finally {
          this.db.close()
        }
        linkSync(fresh, file)
      } catch (error) {
        // Another command was first: use that one.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      } finally {
        rmSync(fresh, { force: true })
      }
    }
    this.db = new DatabaseSync(file, { timeout: 5000, enableForeignKeyConstraints: true })
    chmodSync(file, 0o600)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;')
    if (this.db.prepare('PRAGMA user_version').get()!.user_version !== 1) throw damaged(file)
    this.db.exec(PHONE_SESSIONS)
  }

  close(): void {
    if (this.db.isOpen) this.db.close()
  }

  /** All or nothing, and nobody else (not the reset command either) can write in between. */
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      // On a full disk SQLite has already done it, and a second time would hide the real error.
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  addPerson(name: string): string {
    const id = randomUUID()
    this.db.prepare('INSERT INTO people VALUES (?, ?, ?, ?, NULL)').run(id, name, randomBytes(32), this.now())
    return id
  }
  person(id: string): Person {
    return toPerson(this.db.prepare('SELECT * FROM people WHERE id = ?').get(id)!)
  }
  /** Whose home base this is. There is one. */
  owner(): Person {
    return toPerson(this.db.prepare('SELECT * FROM people ORDER BY rowid LIMIT 1').get()!)
  }

  passkeys(personId: string): Passkey[] {
    return this.db.prepare('SELECT * FROM passkeys WHERE person_id = ? ORDER BY created_at, rowid').all(personId).map(toPasskey)
  }
  passkeyByCredential(credentialId: string): Passkey | null {
    const row = this.db.prepare('SELECT * FROM passkeys WHERE credential_id = ?').get(credentialId)
    return row ? toPasskey(row) : null
  }
  addPasskey(personId: string, credential: Credential, name: string): string {
    const id = randomUUID()
    const now = this.now()
    this.db.prepare('INSERT INTO passkeys VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(
      id, personId, credential.credentialId, credential.publicKey, credential.counter,
      JSON.stringify(credential.transports), name, now)
    this.db.prepare('UPDATE people SET set_up_at = ? WHERE id = ? AND set_up_at IS NULL').run(now, personId)
    return id
  }
  /** False when the passkey was removed in the meantime. */
  passkeyUsed(id: string, counter: number): boolean {
    return this.db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?')
      .run(counter, this.now(), id).changes === 1
  }
  /** Also ends the sessions that were started with it. */
  removePasskey(id: string): void {
    this.db.prepare('DELETE FROM passkeys WHERE id = ?').run(id)
  }

  /** `byPhone`: the computer that a phone let in with this passkey. */
  startSession(personId: string, passkeyId: string, byPhone?: { browser: string; address: string | null }): SessionSecrets {
    const secrets = { cookie: newSecret(), key: newSecret() }
    const now = this.now()
    this.db.prepare('DELETE FROM sessions WHERE seen_at <= ? OR created_at <= ?').run(now - SESSION_IDLE, now - SESSION_MAX)
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)')
      .run(hash(secrets.cookie), hash(secrets.key), personId, passkeyId, now, now)
    if (byPhone) this.db.prepare('INSERT INTO phone_sessions VALUES (?, ?, ?, ?)').run(randomUUID(), hash(secrets.cookie), byPhone.browser, byPhone.address)
    return secrets
  }
  findSession({ cookie, key }: SessionSecrets): Session | null {
    const row = this.#session(hash(cookie))
    if (!row || row.key_hash !== hash(key)) return null
    return { id: row.id, personId: row.person_id, passkeyId: row.passkey_id }
  }
  /** The person did something. Written at most once a minute. */
  touchSession(id: string): void {
    const now = this.now()
    this.db.prepare('UPDATE sessions SET seen_at = ? WHERE id = ? AND seen_at < ?').run(now, id, now - MINUTE)
  }
  isSessionAlive(id: string): boolean {
    return this.#session(id) !== undefined
  }
  /** Whose it is, while it lasts. */
  sessionPerson(id: string): string | null {
    return this.#session(id)?.person_id ?? null
  }
  #session(id: string): Row | undefined {
    const now = this.now()
    return this.db.prepare('SELECT * FROM sessions WHERE id = ? AND seen_at > ? AND created_at > ?')
      .get(id, now - SESSION_IDLE, now - SESSION_MAX)
  }
  endSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  }
  phoneSessions(session: Session): PhoneSession[] {
    const now = this.now()
    return this.db.prepare(`SELECT p.id, p.browser, p.address, s.id AS session_id, s.created_at, k.name FROM phone_sessions p
      JOIN sessions s ON s.id = p.session_id JOIN passkeys k ON k.id = s.passkey_id
      WHERE s.person_id = ? AND s.seen_at > ? AND s.created_at > ? ORDER BY s.created_at, s.rowid`)
      .all(session.personId, now - SESSION_IDLE, now - SESSION_MAX)
      .map((r: Row) => ({ id: r.id, browser: r.browser, address: r.address, startedAt: r.created_at, by: r.name, current: r.session_id === session.id }))
  }
  endPhoneSession(personId: string, id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE person_id = ? AND id = (SELECT session_id FROM phone_sessions WHERE id = ?)').run(personId, id)
  }
  endAllSessions(): void {
    this.db.prepare('DELETE FROM sessions').run()
  }

  /** A new link replaces the person's previous one. Returns the secret part. */
  newLink(personId: string): string {
    const secret = newSecret()
    this.db.prepare('INSERT OR REPLACE INTO links VALUES (?, ?, ?)').run(hash(secret), personId, this.now() + LINK_TTL)
    return secret
  }
  /** Whose link this is, as long as it works: not used, not expired, and the person has no passkey yet. */
  linkOwner(linkHash: string): Person | null {
    const row = this.db.prepare(`SELECT person_id FROM links WHERE id = ? AND expires_at > ?
      AND NOT EXISTS (SELECT 1 FROM passkeys WHERE passkeys.person_id = links.person_id)`).get(linkHash, this.now())
    return row ? this.person(row.person_id as string) : null
  }
  useLink(linkHash: string): void {
    this.db.prepare('DELETE FROM links WHERE id = ?').run(linkHash)
  }

  /** Forgets all passkeys, which also ends every session. */
  resetPerson(personId: string): void {
    this.db.prepare('DELETE FROM passkeys WHERE person_id = ?').run(personId)
    this.db.prepare('DELETE FROM links WHERE person_id = ?').run(personId)
  }

  note(key: string): string | null {
    return (this.db.prepare('SELECT value FROM notes WHERE key = ?').get(key)?.value as string) ?? null
  }
  deleteNote(key: string): void {
    this.db.prepare('DELETE FROM notes WHERE key = ?').run(key)
  }
  setNote(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO notes VALUES (?, ?)').run(key, value)
  }
}
