/**
 * Knowledge while home base runs: the Postgres of this home base with the person's own database,
 * and the shared one. Without containers that is kept here too. With them it is a Postgres apart on
 * the main server, and the file `login` in the folder below says how to get in: see shared-command.ts.
 * It starts beside the rest, so that whatever goes wrong with it, the chat still works.
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { KeptPostgres } from './kept-postgres.ts'
import { Knowledge, type Connection, type Login, type Look, type Where } from './knowledge.ts'
import { suffix } from './packages.ts'
import { Postgres } from './postgres.ts'
import { writeWhole } from './whole-file.ts'
import { Refusal } from './refusal.ts'

/** For the command, which is another process of the same account. */
const loginFile = (dataFolder: string) => join(dataFolder, 'postgres', 'login')
/** A second home base under this account, such as the one to try a new version, stays away from the family's data. */
const fromServer = () => process.env.HOME_BASE_SHARED || `/srv/home-base-shared${suffix}`
const givenFile = () => join(fromServer(), 'login')

/** Whether the main server keeps what is shared. Then never one of our own, also not when we are not let in. */
export function sharedElsewhere(): boolean {
  try { return statSync(fromServer()).isDirectory() } catch { return false }
}
/** Another one after each change of what the main server gave. */
function stamp(): string {
  if (!sharedElsewhere()) return 'here'
  try { const { ino, mtimeMs, size } = statSync(givenFile()); return `${ino} ${mtimeMs} ${size}` } catch { return 'nothing' }
}
/** The shared database that this home base may use now. */
function sharedFor({ shared }: Login): Connection | null {
  if (!sharedElsewhere()) return shared
  try { return JSON.parse(readFileSync(givenFile(), 'utf8')) } catch { return null }
}
export function openKnowledge(dataFolder: string, look: Look): Knowledge | null {
  try {
    const login = JSON.parse(readFileSync(loginFile(dataFolder), 'utf8')) as Login
    return new Knowledge({ own: login.own, shared: sharedFor(login) }, look)
  } catch { return null }
}

export class KnowledgeRoom {
  #kept: KeptPostgres
  #login: Login | null = null
  #knowledge: Knowledge | null = null
  #stamp = ''
  #pages = 0
  #managed: boolean
  #look: Look | undefined
  #says = 'Your notes and pages are being made ready. Try again in a moment.'
  /** When it runs, or could not be started. */
  started: Promise<void>

  /** @param given managed: in a container. Then it never keeps a shared database itself, which nobody else would see. look: see Knowledge. */
  constructor(dataFolder: string, log: (line: string) => void, { managed = false, programs, look }: { managed?: boolean; programs?: string; look?: Look } = {}) {
    this.#look = look
    this.#managed = managed
    this.#kept = new KeptPostgres(dataFolder, new Postgres(dataFolder, programs), async (keeper) => {
      this.#login = await keeper.prepare('the owner', { shared: !managed && !sharedElsewhere() })
      writeWhole(loginFile(dataFolder), JSON.stringify(this.#login), 0o600)
    }, log)
    this.started = this.#kept.start().catch((error) => {
      this.#says = `Notes and pages do not work now. ${(error as Error).message}`
      log(this.#says)
    })
  }
  /** Looks each time at what the main server gives, so letting someone in or out needs no restart. */
  #now(): Knowledge | null {
    if (!this.#login) return null
    const stamped = stamp()
    this.#knowledge ??= new Knowledge({ own: this.#login.own, shared: null }, this.#look)
    // The main server lets the owner in as soon as their data is there. In a container it means: not let in.
    if (stamped !== this.#stamp) this.#knowledge.share(sharedFor(this.#login), !this.#managed && stamped === 'nothing')
    this.#stamp = stamped
    return this.#knowledge
  }
  ready = (): Knowledge => {
    const knowledge = this.#now()
    if (!knowledge) throw new Refusal(503, this.#says)
    return knowledge
  }
  /** How many pages there are. Asked at every opening of home base, so a slow or broken database may not hold that up. */
  pages = async (): Promise<number> => {
    const knowledge = this.#now()
    const count = async (where: Where) => (await knowledge?.count(where, 'page').catch(() => 0)) ?? 0
    const asked = Promise.all([count('own'), count('shared')]).then(([own, shared]) => { this.#pages = own + shared })
    await Promise.race([asked, new Promise((then) => setTimeout(then, 500))])
    return this.#pages
  }
  async close(): Promise<void> {
    await this.#knowledge?.close()
    await this.#kept.close()
  }
}
