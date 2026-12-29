/**
 * Who keeps the databases of this home base: the person's own, and on the main server the shared
 * one. Makes them, says who may get in, cleans up the history, and makes and puts back backups.
 * All others use knowledge.ts, which has only the login of one person.
 *
 * The superuser makes logins and empty databases, and never does anything inside one that holds
 * data: that is for `keeper`, a login that owns the tables and has no other rights.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import type { Found } from './hiding.ts'
import { placeOf, type Connection, type Login, type Look, type Where } from './knowledge.ts'
import { Problem } from './problems.ts'
import { NoPostgres, SUPERUSER, type Postgres } from './postgres.ts'
import { takeLock } from './running.ts'
import { writeWhole } from './whole-file.ts'

const STRUCTURE = fileURLToPath(new URL('knowledge.sql', import.meta.url))
const KEEPER = 'keeper'
/** The person of this home base. */
const ME = 'me'
/** Who may let others in, for `letIn`. */
export const OWNER = 'owner'
/** What a backup holds, in the order in which it goes back. */
const ROWS = ['origin', 'member', 'kind', 'item', 'link', 'change']
/** In a backup: how far the changes in it go. */
export const UP_TO = 'up-to'
const HISTORY_DAYS = 90
const BACKUPS = 14
/** Of all backups together. A full disk would stop Postgres for everybody. */
const ROOM = 3 * 1024 ** 3
/** Something of one person that takes longer than this many seconds keeps others waiting, so it is ended. */
const TOO_LONG = 30
/** With 4 connections each, this is what the server has room for: see max_connections in postgres.ts. */
const MOST_MEMBERS = 18
const newPassword = () => randomBytes(24).toString('base64url')

/** The newest of each day, 14 days; and all of the last day, so that one made by hand is still there after another. The most useful first. */
function toKeep(names: string[]): { name: string; stays: boolean }[] {
  const all = names.filter((name) => /^\d{4}-/.test(name) && !name.endsWith('.new')).sort().reverse()
  const day = (name: string) => name.slice(0, 10)
  const newest = all.filter((name, at) => at === 0 || day(name) !== day(all[at - 1]!))
  const others = all.filter((name) => !newest.includes(name))
  return [...newest.map((name, at) => ({ name, stays: at < BACKUPS })), ...others.map((name) => ({ name, stays: day(name) === day(all[0]!) }))]
}
/** Another command can be removing it now. */
function sizeOf(folder: string): number {
  try { return readdirSync(folder).reduce((sum, file) => sum + statSync(join(folder, file)).size, 0) } catch { return 0 }
}

/** Rows that are looked through at once. A text can have 300,000 signs. */
const ROWS_AT_ONCE = 100
/** Where keys of the person stand, each place once, without a word of what is there. */
async function keysIn(client: pg.Client, look: Look): Promise<string[]> {
  await client.query('set statement_timeout = 0')
  const places = new Set<string>()
  const each = async (rows: any[], say: (row: any, path: Found['path']) => string) => {
    for (let from = 0; from < rows.length;) {
      const found = await look(rows.slice(from))
      if (!found) return
      const [at, ...path] = found.path
      from += Number(at)
      places.add(`"${found.key}" in ${say(rows[from], path)}`)
      from++
    }
  }
  for (const [table, say] of [['item', (row: any, path: Found['path']) => `item ${row.id}, ${placeOf(path)}`], ['change', () => 'the history']] as const)
    for (let last = 0; ;) {
      const { rows } = await client.query(`select * from ${table} where id > $1 order by id limit ${ROWS_AT_ONCE}`, [last])
      await each(rows, say)
      if (rows.length < ROWS_AT_ONCE) break
      last = rows.at(-1).id
    }
  await each((await client.query('select * from kind')).rows, ({ name }) => `the kind ${name}`)
  await each((await client.query(`select word, a, b from link where word <> ''`)).rows, ({ a, b }) => `the link of item ${a} to ${b}`)
  return [...places]
}

export class Keeper {
  #postgres: Postgres
  #file: string
  #ids: string
  constructor(postgres: Postgres) {
    this.#postgres = postgres
    this.#file = join(postgres.folder, 'logins')
    this.#ids = join(postgres.folder, 'whose')
  }
  /** Who has which login now, by what the caller knows them by. A name is no proof: two people can have the same. */
  get #whose(): Record<string, string> { return this.#read(this.#ids) }
  /** Read each time: the command that lets someone in is another process. */
  get #passwords(): Record<string, string> {
    return this.#read(this.#file)
  }
  #read = (file: string) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  /** Whole or not at all, and one at a time: other commands write in it too. */
  #write(file: string, change: (all: Record<string, string>) => void): void {
    const lock = takeLock(`${file}.lock`, 5000)
    if (!lock) throw new Problem('The logins are being changed. Try again in a moment.')
    try {
      const all = this.#read(file)
      change(all)
      writeWhole(file, JSON.stringify(all), 0o600)
    } finally { lock.release() }
  }
  async #newPassword(user: string): Promise<void> {
    const password = newPassword()
    await this.#all(`alter role ${user} password '${password}'`)
    this.#write(this.#file, (all) => { all[user] = password })
  }
  async #as<T>(user: string, database: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ host: this.#postgres.socket, user, password: this.#password(user), database })
    // When Postgres stops in the middle. Whoever asked hears it from their question.
    client.on('error', () => {})
    await client.connect()
    try { return await work(client) } finally { await client.end() }
  }
  #password = (user: string) => user === SUPERUSER ? this.#postgres.password : this.#passwords[user]!
  #all = (sql: string, values: unknown[] = []) => this.#as(SUPERUSER, 'postgres', async (client) => (await client.query(sql, values)).rows)
  #program = (name: string, args: string[]) => this.#postgres.program(name, args, KEEPER, this.#password(KEEPER))
  #databases = async (): Promise<Where[]> => (await this.#all(`select datname from pg_database where datname in ('own', 'shared') order by 1`)).map(({ datname }) => datname)

  async #login(user: string, options: string): Promise<void> {
    if (!(await this.#all('select from pg_roles where rolname = $1', [user])).length) await this.#all(`create role ${user} login ${options}`)
    if (!this.#passwords[user]) await this.#newPassword(user)
  }
  /** What this person has. `shared`: this is the main server, and it keeps the shared database. Again changes nothing. */
  async prepare(name: string, { shared = false } = {}): Promise<Login> {
    await this.#roles()
    await this.#login(ME, 'connection limit 15 in role editor, structure')
    const all: Where[] = shared ? ['own', 'shared'] : ['own']
    for (const database of all) {
      await this.#whole(database)
      await this.#structure(database)
      await this.#all(`grant connect on database ${database} to ${ME}`)
      await this.#named(database, ME, name)
    }
    const mine = (database: Where): Connection => ({ socket: this.#postgres.socket, user: ME, password: this.#password(ME), database })
    return { own: mine('own'), shared: shared ? mine('shared') : null }
  }
  async #roles(): Promise<void> {
    for (const role of ['editor', 'structure']) if (!(await this.#all('select from pg_roles where rolname = $1', [role])).length) await this.#all(`create role ${role} nologin`)
    for (const database of ['postgres', 'template1']) await this.#all(`revoke all on database ${database} from public`)
    await this.#login(KEEPER, 'connection limit 5')
  }
  /** Only what is shared, for a Postgres apart. Nobody is in it by themselves, also not the owner. */
  async prepareShared(): Promise<void> {
    await this.#roles()
    await this.#whole('shared')
    await this.#structure('shared')
  }
  has = async (name: Where): Promise<boolean> => (await this.#databases()).includes(name)
  /** There, and open. Also after a restore that was cut off. Never an empty one in the place of one with data. */
  async #whole(name: Where): Promise<void> {
    const known = new Map((await this.#all('select datname, datallowconn from pg_database')).map((one) => [one.datname, one.datallowconn]))
    if (known.has(name)) {
      if (!known.get(name)) await this.#all(`alter database ${name} allow_connections true`)
      return
    }
    if (known.has(`${name}_old`)) throw new NoPostgres(`The database "${name}" is gone, but "${name}_old" is there. Nothing was changed. Ask whoever knows Postgres to look before anything else.`)
    // Under another name until it is closed to others, so that it is never there half made.
    const fresh = `${name}_new`
    await this.#all(`drop database if exists ${fresh}`)
    await this.#empty(fresh)
    await this.#all(`alter database ${fresh} rename to ${name}`)
  }
  /** Nobody gets in by itself: Postgres lets everybody into a new one. */
  async #empty(name: string): Promise<void> {
    await this.#all(`create database ${name} template template0 owner ${KEEPER}`)
    await this.#all(`revoke all on database ${name} from public`)
    // Large objects would stay out of the history. There is nothing in it yet, so the superuser may.
    await this.#as(SUPERUSER, name, (client) => client.query(`do $$ declare f regprocedure; begin
      for f in select oid::regprocedure from pg_proc where pronamespace = 'pg_catalog'::regnamespace and proname ~ '^(lo_|loread|lowrite)'
      loop execute format('revoke execute on function %s from public', f); end loop; end $$`))
  }
  async #structure(name: string): Promise<void> {
    if (await this.#program('psql', ['-X', '-q', '-d', name, '-f', STRUCTURE]) === null) throw new NoPostgres(`The tables of ${name} could not be made.`)
  }
  #named = (database: string, login: string, name: string) => this.#as(KEEPER, database, (client) =>
    client.query('insert into member values ($1, $2) on conflict (login) do update set name = excluded.name', [login, name]))

  /** Everyone who was ever let into the shared database, and whether they are now. */
  async members(): Promise<{ login: string; name: string; in: boolean }[]> {
    if (!await this.has('shared')) throw new Problem('There is no shared database here.')
    const known = await this.#as(KEEPER, 'shared', async (client) => (await client.query(`select login, name from member where login ~ '^m[0-9]+$' order by substr(login, 2)::int`)).rows)
    const can = new Set((await this.#all(`select rolname from pg_roles where rolcanlogin and rolname ~ '^m[0-9]+$' and has_database_privilege(rolname, 'shared', 'connect')`)).map(({ rolname }) => rolname))
    return known.map(({ login, name }) => ({ login, name, in: can.has(login) }))
  }
  /**
   * Lets someone into the shared database. Their login has a number: everyone can see which logins there
   * are. Whoever is in already gets a new password, and the old one is worth nothing. A login that was shut
   * out is never given again.
   * @param id What the caller knows them by, such as the number of their container. OWNER may also add kinds.
   * @param name Only to show.
   */
  letIn = (id: string, name: string): Promise<Connection> => this.#alone(() => this.#letIn(id, name))
  /** The number someone has or gets. Also of whoever is not in yet. */
  async #numberOf(id: string): Promise<string> {
    const known = this.#whose[id]
    if (known) return known
    // Also after those that a restore forgot: a login is never given twice.
    const logins = (await this.#all(`select rolname from pg_roles where rolname ~ '^m[0-9]+$'`)).map(({ rolname }) => rolname)
    const user = `m${Math.max(0, ...logins.map((login) => Number(login.slice(1)))) + 1}`
    await this.#login(user, 'connection limit 4 in role editor')
    this.#write(this.#ids, (all) => { all[id] = user })
    return user
  }
  async #letIn(id: string, name: string): Promise<Connection> {
    const all = await this.members()
    const known = this.#whose[id]
    if (all.filter((one) => one.in && one.login !== known).length >= MOST_MEMBERS) throw new Problem(`There is room for ${MOST_MEMBERS} others.`)
    const user = await this.#numberOf(id)
    await this.#newPassword(user)
    await this.#all(id === OWNER ? `grant structure to ${user}` : `revoke structure from ${user}`)
    await this.#named('shared', user, name)
    await this.#all(`alter role ${user} login`)
    await this.#all(`grant connect on database shared to ${user}`)
    return { socket: this.#postgres.socket, user, password: this.#password(user), database: 'shared' }
  }
  /** One at a time, or two people could get the same number. */
  async #alone<T>(work: () => Promise<T>): Promise<T> {
    const lock = takeLock(join(this.#postgres.folder, 'members'), 5000)
    if (!lock) throw new Problem('Someone else is being let in or shut out, or a backup is being put back. Try again in a moment.')
    try { return await work() } finally { lock.release() }
  }
  /** At once, also where they are connected now. In the history their name gets the day, to tell them from another with that name. */
  shutOut = (user: string): Promise<void> => this.#alone(() => this.#shutOut(user))
  async #shutOut(user: string): Promise<void> {
    const known = (await this.members()).find(({ login }) => login === user)
    if (!known) return
    await this.#all(`revoke connect on database shared from ${user}`)
    await this.#all(`alter role ${user} nologin`)
    await this.#all('select pg_terminate_backend(pid) from pg_stat_activity where usename = $1', [user])
    this.#write(this.#ids, (all) => { for (const [id, login] of Object.entries(all)) if (login === user) delete all[id] })
    if (known.in) await this.#named('shared', user, `${known.name} (until ${new Date().toISOString().slice(0, 10)})`)
  }

  /** What was changed longer ago cannot be undone any more. Once a day is enough. */
  async tidy(days = HISTORY_DAYS): Promise<void> {
    for (const name of await this.#databases()) await this.#as(KEEPER, name, async (client) => {
      await client.query('set statement_timeout = 0')
      const { rowCount } = await client.query('delete from change where at < now() - make_interval(days => $1)', [days])
      // Files do not get smaller by themselves. This keeps everybody out for a while, so only when it is nearly full and something went.
      if (rowCount && (await client.query('select room_used() > 0.75 as full')).rows[0].full) await client.query('vacuum full')
    })
  }
  /** By how long it goes on and not by what it does: whoever wants to can look busy, or begin a new transaction again and again. */
  endTooLong = (seconds = TOO_LONG) => this.#all(`select pg_terminate_backend(pid) from pg_stat_activity
    where usename not in ($1, $2) and usename !~ '^loader_' and least(xact_start, case state when 'active' then query_start end) < now() - make_interval(secs => $3)`, [SUPERUSER, KEEPER, seconds])

  async dump(name: Where, file: string): Promise<void> {
    if (await this.#program('pg_dump', ['-Fc', '-f', file, name]) === null) throw new NoPostgres(`The backup of ${name} failed. Is there room on the disk?`)
  }
  /** Another one after each change, in any of the databases. */
  changes = async (): Promise<string> => JSON.stringify(await Promise.all((await this.#databases()).map((name) =>
    this.#as(KEEPER, name, async (client) => [name, (await client.query('select coalesce(max(id), 0) as last from change')).rows[0].last]))))
  /** A file per database, in a folder with the date. Complete, or not there. */
  async backUp(to: string, now = new Date()): Promise<string> {
    const folder = join(to, now.toISOString().slice(0, 23).replaceAll(/[:.]/g, ''))
    const fresh = `${folder}.new`
    mkdirSync(to, { recursive: true, mode: 0o700 })
    // What is left of one that was cut off. One of the last hours can be another that is being made now.
    for (const half of readdirSync(to).filter((name) => name.endsWith('.new'))) {
      const made = statSync(join(to, half), { throwIfNoEntry: false })
      if (made && Date.now() - made.mtimeMs > 6 * 60 * 60_000) rmSync(join(to, half), { recursive: true, force: true })
    }
    // Fails if another has this name. One never takes the place of another.
    if (existsSync(folder)) throw new Problem('There is a backup of this very moment already. Try again.')
    mkdirSync(fresh, { mode: 0o700 })
    try {
      const names = await this.#databases()
      if (!names.length) throw new NoPostgres('There is no database to make a backup of.')
      // First, so that what comes in while the backup is made counts as not in it.
      writeFileSync(join(fresh, UP_TO), await this.changes())
      for (const name of names) await this.dump(name, join(fresh, `${name}.dump`))
    } catch (error) {
      rmSync(fresh, { recursive: true, force: true })
      throw error
    }
    renameSync(fresh, folder)
    let room = ROOM
    for (const one of toKeep(readdirSync(to))) {
      // The newest always stays.
      if ((room -= sizeOf(join(to, one.name))) >= 0 && one.stays || join(to, one.name) === folder) continue
      rmSync(join(to, one.name), { recursive: true, force: true })
    }
    return folder
  }
  /**
   * Beside the one there is, and only when all is in they change places. The tables come from
   * knowledge.sql and only the rows from the file, read in by a login that can only add rows.
   */
  /**
   * With a key of the person in it, their own comes back all the same, and the answer says where it stands.
   * What is shared does not: everybody who is let in would read it, also in the history.
   */
  restore = (folder: string, name: Where, look: Look = () => null): Promise<string[]> => this.#alone(async () => {
    const file = join(folder, `${name}.dump`)
    if (!existsSync(file) || !(await this.#databases()).includes(name)) throw new Problem(`There is no backup of "${name}" in ${folder}.`)
    return await this.#putBack(file, name, { look })
  })
  /**
   * What the owner's home base kept as shared by itself comes in the place of what is here. Before anybody
   * is let in, and until then it can be done again. There the owner was `me`; here they have a number.
   */
  take = (file: string): Promise<void> => this.#alone(async () => {
    if (!existsSync(file)) throw new Problem(`There is no file ${file}.`)
    if ((await this.members()).some((one) => one.in)) throw new Problem('Someone is let in already, and this would replace what they have. Nothing was changed.')
    await this.#putBack(file, 'shared', { me: await this.#numberOf(OWNER) })
  })
  /**
   * The rows of a file. pg_restore runs what is in it as it stands, and somebody can have changed it. So
   * with a login that exists only now, and that can do nothing but add rows here.
   */
  async #load(file: string, name: Where, fresh: string): Promise<void> {
    const loader = `loader_${name}`
    const password = newPassword()
    // One that was cut off: what it could reach went with the database that was dropped.
    await this.#all(`drop role if exists ${loader}`)
    await this.#all(`create role ${loader} login connection limit 5 password '${password}'`)
    try {
      await this.#all(`grant connect on database ${fresh} to ${loader}`)
      await this.#as(KEEPER, fresh, (client) => client.query(`grant usage on schema public to ${loader}; grant insert on ${ROWS.join(', ')} to ${loader}`))
      // One by one, because each needs what is in those before it.
      for (const table of ROWS)
        if (await this.#postgres.program('pg_restore', ['--data-only', '--single-transaction', '--exit-on-error', '-t', table, '-d', fresh, file], loader, password) === null)
          throw new NoPostgres('This backup could not be read. Nothing was changed.')
      await this.#as(KEEPER, fresh, (client) => client.query(`revoke all on ${ROWS.join(', ')} from ${loader}; revoke all on schema public from ${loader}`))
    } finally {
      await this.#all(`alter role ${loader} nologin`)
      await this.#all('select pg_terminate_backend(pid) from pg_stat_activity where usename = $1', [loader])
    }
    await this.#all(`revoke all on database ${fresh} from ${loader}`)
    await this.#all(`drop role ${loader}`)
  }
  /** @param me Whose login `me` was, in a file of the owner's home base. */
  async #putBack(file: string, name: Where, { me, look = () => null }: { me?: string; look?: Look }): Promise<string[]> {
    const [fresh, old] = [`${name}_new`, `${name}_old`]
    await this.#all(`drop database if exists ${fresh}`)
    await this.#empty(fresh)
    await this.#structure(fresh)
    const triggers = (how: string) => ['kind', 'item', 'link'].map((table) => `alter table ${table} ${how} trigger user`).join('; ')
    await this.#as(KEEPER, fresh, (client) => client.query(`truncate origin, member, kind, item, link, change; ${triggers('disable')}`))
    let kept: string[] = []
    try {
      await this.#load(file, name, fresh)
      kept = await this.#as(KEEPER, fresh, (client) => keysIn(client, look))
      if (kept.length && name === 'shared')
        throw new Problem(`Nothing was changed, because keys of the person stand in what is shared in this backup: ${kept.join('; ')}. Everybody who is let in could read them. Make a new key where the old one came from, and put it in the place of the old one on the page Keys. Then this backup can go back.`)
      const { known, id, last } = await this.#as(KEEPER, name, async (client) => ({
        known: (await client.query('select login, name from member')).rows as { login: string; name: string }[],
        id: (await client.query('select id from origin')).rows[0].id as string,
        last: (await client.query('select item_id_seq.last_value as item, change_id_seq.last_value as change from item_id_seq, change_id_seq')).rows[0] as { item: number; change: number },
      }))
      await this.#as(KEEPER, fresh, async (client) => {
        // All that was ever kept goes through this, so it can take long.
        await client.query('set statement_timeout = 0')
        await client.query('begin')
        const here = (await client.query('select from origin where id = $1', [id])).rowCount
        if (!here) await fromElsewhere(client, me ?? (known.some(({ login }) => login === ME) ? ME : null))
        // Who is known now, also who came after this backup was made.
        for (const { login, name } of known) await client.query('insert into member values ($1, $2) on conflict (login) do update set name = excluded.name', [login, name])
        await client.query('delete from origin')
        await client.query('insert into origin (id) values ($1)', [id])
        // Past every number that was ever given, also after this backup: an undo can bring one back, and a phone can still have a change for it.
        // Of changes too: by their number pages and backups see that there is something new.
        await client.query(`select setval('change_id_seq', greatest((select max(id) from change), $2::bigint) + 1, false), setval('item_id_seq', greatest(
          (select max(id) from item), (select max((coalesce(before, after)->>'id')::bigint) from (select before, after from change where what = 'item') c), $1::bigint) + 1, false)`, [last.item, last.change])
        await client.query(triggers('enable'))
        await client.query('commit')
      })
    } catch (error) {
      await this.#all(`drop database if exists ${fresh} with (force)`)
      throw error
    }
    // Kinds that came after this backup was made.
    await this.#structure(fresh)
    // Who may get in is not in the file. It stays as it is now.
    for (const { rolname } of await this.#all(`select rolname from pg_roles where rolname ~ '^(me|m[0-9]+)$' and has_database_privilege(rolname, $1, 'connect')`, [name]))
      await this.#all(`grant connect on database ${fresh} to ${rolname}`)
    await this.#all(`drop database if exists ${old} with (force)`)
    await this.#all(`alter database ${name} allow_connections false`)
    await this.#all('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [name])
    // Both or neither. Cut off before this, the next start opens the one there was: see #whole.
    await this.#as(SUPERUSER, 'postgres', async (client) => {
      await client.query('begin')
      await client.query(`alter database ${name} rename to ${old}`)
      await client.query(`alter database ${fresh} rename to ${name}`)
      await client.query('commit')
    }).catch(async (error) => {
      await this.#all(`alter database ${name} allow_connections true`)
      throw error
    })
    return kept
  }
}

/**
 * In another Postgres the same logins are of others, and the same numbers of other actions. So the logins
 * become names, with a word that no login has, and the actions get numbers that this one never reaches.
 */
async function fromElsewhere(client: pg.Client, me: string | null): Promise<void> {
  for (const [table, column] of [['item', 'changed_by'], ['change', 'who']])
    await client.query(`update ${table} set ${column} = case when ${column} = '${ME}' and $1::text is not null then $1
      else coalesce((select name from member where login = ${column}), 'someone') || ' (from elsewhere)' end where ${column} ~ '^(${ME}|m[0-9]+)$'`, [me])
  await client.query('delete from member')
  await client.query(`update change set action = (1000000000000000 + number)::text::xid8
    from (select action as was, row_number() over (order by min(id)) as number from change group by action) one where action = was`)
}
