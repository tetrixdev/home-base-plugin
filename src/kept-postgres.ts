/** A Postgres of ours that stays up while home base runs: started again when it stops, kept up to date, backed up and tidied. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Keeper, UP_TO } from './keeper.ts'
import type { Postgres } from './postgres.ts'
import { hurried } from './stop.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Security updates of Postgres. After a failure, such as without internet, it tries again sooner. */
const LOOK_EVERY = 7 * 24 * HOUR
const TRY_AGAIN = 6 * HOUR
/** Whoever stops us waits 10 to 15 seconds, and Postgres has to stop in that time too. */
const AT_STOP = 5000
export const backupsOf = (dataFolder: string) => join(dataFolder, 'knowledge-backups')
function newestBackup(dataFolder: string): string | null {
  const to = backupsOf(dataFolder)
  return (existsSync(to) ? readdirSync(to) : []).filter((name) => /^\d{4}-/.test(name) && !name.endsWith('.new')).sort().at(-1) ?? null
}
/** The day, such as 2026-01-31. */
export const lastBackup = (dataFolder: string): string | null => newestBackup(dataFolder)?.slice(0, 10) ?? null
/** Null: one from before this was written in it. */
function upTo(backup: string): string | null {
  try { return readFileSync(join(backup, UP_TO), 'utf8') } catch { return null }
}

export class KeptPostgres {
  readonly keeper: Keeper
  #folder: string
  #postgres: Postgres
  #prepare: (keeper: Keeper) => Promise<void>
  #updates: boolean
  #timers: NodeJS.Timeout[] = []
  #log: (line: string) => void
  #tried = -Infinity
  /** How long until the next try, after one that failed, and since when. */
  #wait = 0
  #failed = 0
  #prepared = false
  #busy: Promise<void> | null = null
  #saving: Promise<void> | null = null
  #closed = false
  #said = ''

  /**
   * @param prepare What has to be there before it is used. Each time after it was away, and again it changes nothing.
   * @param updates Whether it looks for a newer Postgres by itself. Not where there is no internet.
   */
  constructor(dataFolder: string, postgres: Postgres, prepare: (keeper: Keeper) => Promise<void>, log: (line: string) => void, { updates = true } = {}) {
    this.#folder = dataFolder
    this.#postgres = postgres
    this.keeper = new Keeper(postgres)
    this.#prepare = prepare
    this.#updates = updates
    this.#log = (line) => {
      // What is tried again and again is not said again and again.
      if (line !== this.#said) log(`Knowledge: ${this.#said = line}`)
    }
  }
  /** Fails when the first try does. It goes on trying. */
  async start(): Promise<void> {
    const care = (work: () => Promise<unknown>) => () => { if (this.#prepared) work().catch((error) => { if (!this.#closed) this.#log((error as Error).message) }) }
    this.#timers = [
      setInterval(() => { this.#up().catch((error) => this.#log((error as Error).message)) }, MINUTE),
      setInterval(care(() => this.keeper.endTooLong()), 20_000), setInterval(care(() => this.#save()), HOUR), setInterval(care(() => this.#newer()), HOUR)]
    for (const timer of this.#timers) timer.unref()
    await this.#up()
    care(() => this.#save())()
    // A start is often an update of home base, so then a day is long enough.
    care(() => this.#newer(24 * HOUR))()
  }
  async #up(): Promise<void> {
    if ((this.#prepared && this.#postgres.runs) || this.#busy || this.#closed || Date.now() - this.#failed < this.#wait) return
    const again = this.#prepared
    try {
      await this.#again()
      this.#wait = 0
      if (again) this.#log('Postgres had stopped. It runs again.')
    } catch (error) {
      this.#failed = Date.now()
      this.#wait = Math.min(HOUR, this.#wait * 2 || MINUTE)
      throw error
    }
  }
  #again(): Promise<void> {
    return this.#busy ??= (async () => {
      this.#prepared = false
      await this.#postgres.stop()
      const refused = await this.#postgres.start()
      if (refused) this.#log(refused)
      await this.#prepare(this.keeper)
      this.#prepared = true
    })().finally(() => { this.#busy = null })
  }
  /** Takes a newer Postgres. That is about a second without it: a page keeps what it could not send, and sends it again. */
  async #newer(every = LOOK_EVERY): Promise<void> {
    if (!this.#updates || Date.now() - (this.#postgres.looked()?.getTime() ?? 0) < every || Date.now() - this.#tried < TRY_AGAIN) return
    this.#tried = Date.now()
    if (!await this.#postgres.fetch()) return
    await this.#busy?.catch(() => { /* it was logged */ })
    if (this.#closed) return
    const was = this.#postgres.version()
    await this.#again()
    if (this.#postgres.version() !== was) this.#log(`Postgres went from ${was} to ${this.#postgres.version()}`)
  }
  /** One each day, and another within the hour when something changed since. */
  #save(): Promise<void> {
    return this.#saving ??= (async () => {
      const to = backupsOf(this.#folder)
      const last = newestBackup(this.#folder)
      const today = lastBackup(this.#folder) === new Date().toISOString().slice(0, 10)
      if (today && upTo(join(to, last!)) === await this.keeper.changes()) return
      if (this.#closed) this.#log('Making a last backup. This takes a few seconds at most.')
      // Tidying also when there is no room for a backup: it makes room.
      try { await this.keeper.backUp(to) } finally { if (!today && !this.#closed) await this.keeper.tidy() }
    })().finally(() => { this.#saving = null })
  }
  async close(): Promise<void> {
    this.#closed = true
    for (const timer of this.#timers) clearInterval(timer)
    await this.#busy?.catch(() => { /* it was logged */ })
    if (this.#prepared && this.#postgres.runs) await this.#lastSave()
    await this.#postgres.stop()
  }
  /** What came in since the last backup. One that takes too long, or when we are asked to stop again, is cut off, leaves nothing, and is made after the next start. */
  async #lastSave(): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    const enough = new Promise<void>((done) => { timer = setTimeout(done, AT_STOP) })
    // One that is being made already can have begun before the last change. When nothing came in since, the second does nothing.
    const saved = (this.#saving ?? Promise.resolve()).catch(() => { /* the next one tries again */ }).then(() => this.#save())
    await Promise.race([enough, hurried, saved.catch((error) => this.#log((error as Error).message))])
    clearTimeout(timer)
  }
}
