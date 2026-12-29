/**
 * Notes, people, places, lists and pages, with a person's own login: their own database, and the
 * shared one if the owner let them in. Used by the pages and by the command that Claude has.
 */
import pg from 'pg'
import type { Found } from './hiding.ts'
import { takeBack, type Undone } from './undo.ts'

export interface Connection { socket: string; user: string; password: string; database: string }
/** Their own is always in this home base. The shared one can be of another; null: nothing is shared with them. */
export interface Login { own: Connection; shared: Connection | null }
export type Where = 'own' | 'shared'
/** By its number, or by its `source` if whoever made it does not know the number yet. */
export type Ref = number | string
export interface Item { id: number; kind: string; title: string; text: string; data: Record<string, any>; part_of: number | null; source: string | null; changed_at: string; by: string }
export interface Given {
  id?: Ref; kind?: string; title?: string; text?: string; data?: Record<string, unknown>; part_of?: Ref | null; source?: string
  parts?: Given[]; links?: { to: Ref; word?: string }[]
}
/** In words for whoever asked. */
export class Wrong extends Error {}
/** Nothing wrong with what was asked: someone else is busy with it, so later it can work. */
export class Busy extends Wrong {
  /** It took too long itself. Then trying again may not help. */
  readonly slow: boolean
  constructor(message: string, slow: boolean) {
    super(message)
    this.slow = slow
  }
}
/** Looks for the keys of the person in a value. Fails when it cannot look, and then nothing is saved. */
export type Look = (value: unknown) => Found | null | Promise<Found | null>
/** Such as "parts 2 text". The names of fields are known not to hold a key. */
export const placeOf = (path: Found['path']) => path.map((step) => step === null ? 'the name of a field' : typeof step === 'number' ? step + 1 : step).join(' ')
class KeyInIt extends Wrong {
  constructor(key: string, place: string) { super(`Not done: the key "${key}" of the person would stand in ${place}. What is here can be read, also in the history and in the backups. Put only the name of the key there.`) }
}
/** Rows of the history that are looked through at once. */
const ROWS_AT_ONCE = 100
/** What is shared is on its way: the owner's data is being moved to the main server. */
export class NotYet extends Busy {
  constructor() { super('What is shared is being moved. Try again in a moment.', false) }
}
/** Which kinds may be read and changed; null: all. */
export type May = { reads: string[]; changes: string[] } | null

const FIELDS = new Set(['id', 'kind', 'title', 'text', 'data', 'part_of', 'source', 'parts', 'links'])
const COLUMNS = 'item.id, kind, title, text, data, part_of, source, changed_at, coalesce((select name from member where login = changed_by), changed_by) as by'
const MOST = 2000
pg.types.setTypeParser(pg.types.builtins.INT8, Number)

function poolFor({ socket, ...login }: Connection): pg.Pool {
  const made = new pg.Pool({ host: socket, ...login, max: 4, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5000, statement_timeout: 15_000 })
  // An idle connection that ends, as when Postgres restarts. The next question makes another.
  made.on('error', () => {})
  // One that is in use: whoever asked hears it from their question.
  made.on('connect', (client) => client.on('error', () => {}))
  return made
}

export class Knowledge {
  #pools: { own: pg.Pool; shared: pg.Pool | null }
  #soon = false
  #look: Look
  /** @param look Nothing with a key of the person in it is saved, also not where only they can read it. */
  constructor({ own, shared }: Login, look: Look = () => null) {
    this.#look = look
    this.#pools = { own: poolFor(own), shared: shared && poolFor(shared) }
  }
  /** From now on this shared database, or none, or it is on its way. What is being asked now still gets its answer. */
  share(shared: Connection | null, soon = false): void {
    this.#soon = soon
    this.#pools.shared?.end().catch(() => {})
    this.#pools.shared = shared && poolFor(shared)
  }
  close = async () => { await Promise.all([this.#pools.own.end(), this.#pools.shared?.end()]) }
  #pool(where: Where): pg.Pool {
    const pool = this.#pools[where]
    if (!pool && this.#soon) throw new NotYet()
    if (!pool) throw new NotShared(NOTHING)
    return pool
  }

  /** One action: all of it happens or nothing, and one undo takes it back. */
  async #action<T>(where: Where, through: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.#pool(where).connect().catch((error) => { throw refused(error) ? new NotShared(NOTHING) : error })
    let broken = false
    try {
      await client.query('begin')
      await client.query(`select set_config('home.through', $1, true)`, [through])
      const result = await work(client)
      await this.#noKeys(client)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback').catch(() => { broken = true })
      throw plain(error)
    } finally {
      client.release(broken)
    }
  }

  /**
   * Looks at what this action leaves behind, whichever way it came: an undo brings back what was there, and
   * SQL can put it together. Not at what was there before, so that a key can be taken out.
   */
  async #noKeys(client: pg.PoolClient): Promise<void> {
    for (let last = 0; ;) {
      const { rows } = await client.query(`select id, what, coalesce(after, before)->'id' as item, through, after from change
        where action = pg_current_xact_id_if_assigned() and id > $1 order by id limit ${ROWS_AT_ONCE}`, [last])
      const found = rows.length ? await this.#look(rows.map(({ through, after }) => ({ after, through }))) : null
      if (found) {
        const [row, ...path] = found.path.filter((step) => step !== 'after')
        const { what, item } = rows[row as number]
        throw new KeyInIt(found.key, [what, item, placeOf(path)].filter(Boolean).join(' '))
      }
      if (rows.length < ROWS_AT_ONCE) return
      last = rows.at(-1).id
    }
  }
  /** Before Postgres hears of it: what it refuses, it can write in its log. */
  async #noKey(given: unknown, of = ''): Promise<void> {
    const found = await this.#look(given)
    if (found) throw new KeyInIt(found.key, of || placeOf(found.path))
  }

  /** Saves new items, and of those with an id only what is given. */
  async save(where: Where, given: Given[], through: string, may: May = null): Promise<{ ids: number[] }> {
    await this.#noKey(given.length === 1 ? given[0] : given)
    return this.#action(where, through, async (client) => {
      const ids: number[] = []
      for (const one of given) ids.push(await this.#one(client, one, may))
      return { ids }
    })
  }
  async #one(client: pg.PoolClient, given: Given, may: May, inside: number | null = null): Promise<number> {
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Wrong('Each item is an object.')
    const unknown = Object.keys(given).filter((key) => !FIELDS.has(key))
    if (unknown.length) throw new Wrong(`An item has no "${unknown.join(', ')}". Fields of its kind go in "data".`)
    const changes = (kind: string | undefined) => { if (may && !may.changes.includes(kind!)) throw new Wrong(`This page may not change a ${kind}.`) }
    const data = given.data ?? {}
    const part = inside ?? (given.part_of === undefined || given.part_of === null ? null : await this.#find(client, given.part_of, may))
    let id: number
    if (given.id !== undefined) {
      id = await this.#find(client, given.id, may)
      const { rows: [{ kind }] } = await client.query('select kind from item where id = $1 for update', [id])
      changes(kind)
      if (given.kind !== undefined && given.kind !== kind) throw new Wrong('The kind of an item cannot change.')
      if (kind === 'page' && given.text !== undefined) checkPage(given.text)
      // Only what is given, so two people who change different fields do not undo each other. Null takes a field away.
      const gone = Object.keys(data).filter((key) => data[key] === null)
      await client.query(`update item set title = coalesce($2, title), text = coalesce($3, text), data = (data || $4::jsonb) - $5::text[],
        part_of = case when $6 then $7 else part_of end where id = $1`,
      [id, given.title ?? null, given.text ?? null, JSON.stringify(data), gone, inside !== null || given.part_of !== undefined, part])
    } else {
      changes(given.kind)
      if (given.kind === 'page') checkPage(given.text ?? '')
      if (!given.kind || !given.title) throw new Wrong('A new item needs a kind and a title.')
      const { rows: [made] } = await client.query(`insert into item (kind, title, text, data, part_of, source) values ($1, $2, $3, $4, $5, $6)
        on conflict (source) do nothing returning id`, [given.kind, given.title, given.text ?? '', JSON.stringify(data), part, given.source ?? null])
      // It came before, and the answer did not arrive.
      if (!made) return await this.#find(client, given.source!, may)
      id = made.id
    }
    for (const each of given.parts ?? []) await this.#one(client, each, may, id)
    for (const { to, word = '' } of given.links ?? [])
      await client.query('insert into link (a, b, word) values ($1, $2, $3) on conflict do nothing', [id, await this.#find(client, to, may), word])
    return id
  }
  async #find(client: pg.PoolClient | pg.Pool, ref: Ref, may: May): Promise<number> {
    const { rows: [found] } = await client.query(`select id, kind from item where ${typeof ref === 'number' ? 'id' : 'source'} = $1`, [ref])
    // To a page, one it may not see is one that is not there.
    if (!found || (may && ![...may.reads, ...may.changes].includes(found.kind))) throw new Wrong(`There is no item ${ref}. It may have been removed.`)
    return found.id
  }
  /** With its parts and links. What is gone already is no problem. */
  remove(where: Where, refs: Ref[], through: string, may: May = null): Promise<void> {
    return this.#action(where, through, async (client) => {
      const { rows } = await client.query(`with recursive gone as (
          select id, kind from item where id = any($1) or source = any($2)
          union select item.id, item.kind from item join gone on part_of = gone.id)
        select id, kind from gone`, [refs.filter((ref) => typeof ref === 'number'), refs.filter((ref) => typeof ref === 'string')])
      const other = may && rows.find(({ kind }) => !may.changes.includes(kind))
      if (other) throw new Wrong(`This page may not remove a ${other.kind}.`)
      await client.query('delete from item where id = any($1)', [rows.map(({ id }) => id)])
    })
  }

  /** For a page. */
  async items(where: Where, { kind, part_of: part, id }: { kind?: unknown; part_of?: unknown; id?: unknown }, may: May): Promise<Item[]> {
    const ref = (value: unknown) => value === undefined ? null : typeof value === 'number' || typeof value === 'string' ? value : -1
    const by = (column: string, value: Ref | null, at: number) => value === null ? `$${at}::text is null` : typeof value === 'number' ? `${column} = $${at}` : `${column} = (select id from item where source = $${at})`
    const [inside, one] = [ref(part), ref(id)]
    const kinds = may ? [...may.reads, ...may.changes] : null
    return await this.#ask(where, `select ${COLUMNS} from item where ($1::text is null or kind = $1) and ($2::text[] is null or kind = any($2))
      and ${by('part_of', inside, 3)} and ${by('id', one, 4)} order by item.id limit ${MOST}`, [typeof kind === 'string' ? kind : null, kinds, inside, one])
  }
  count = async (where: Where, kind: string): Promise<number> => (await this.#ask(where, 'select count(*) as many from item where kind = $1', [kind]))[0].many
  /** For Claude: with all these words in it or in a part of it, the last changed first, with its parts and links. */
  async find(where: Where, words: string[], { kind = null, id = null, most = 20 }: { kind?: string | null; id?: number | null; most?: number } = {}): Promise<any[]> {
    const like = words.map((word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`)
    // The HTML of a page is long and says little; `page get` gives it.
    return await this.#ask(where, `select id, kind, title, case when kind <> 'page' then nullif(text, '') end as text, nullif(data, '{}') as data, part_of,
        (select json_agg(json_strip_nulls(json_build_object('id', p.id, 'kind', p.kind, 'title', p.title, 'data', nullif(p.data, '{}'))) order by p.id) from item p where p.part_of = item.id) as parts,
        (select json_agg(json_build_object('id', o.id, 'kind', o.kind, 'title', o.title, 'word', l.word, 'to', l.a = item.id)) from link l join item o on o.id = case when l.a = item.id then l.b else l.a end where item.id in (l.a, l.b)) as links
      from item where ($1::text is null or kind = $1) and ($2::bigint is null or id = $2)
        and concat_ws(' ', title, case when kind <> 'page' then text end, data::text, (select string_agg(p.title, ' ') from item p where p.part_of = item.id)) ilike all ($3)
      order by changed_at desc, id desc limit $4`, [kind, id, like, most])
  }
  async #ask(where: Where, sql: string, values: unknown[] = []): Promise<any[]> {
    return (await this.#pool(where).query(sql, values).catch((error) => { throw refused(error) ? new NotShared(NOTHING) : plain(error) })).rows
  }
  /** Goes up with every change. Null: nothing is shared with this person. */
  async latest(where: Where): Promise<number | null> {
    try {
      return (await this.#ask(where, 'select coalesce(max(id), 0) as last from change'))[0].last
    } catch (error) {
      if (error instanceof NotShared) return null
      throw error
    }
  }
  /** One statement: with a "commit" between several, a part of it would be saved before we look at it. */
  async sql(where: Where, text: string, through: string): Promise<any> {
    await this.#noKey(text, 'the SQL')
    return this.#action(where, through, async (client) => {
      const { rows, command, rowCount } = await client.query({ text, queryMode: 'extended' } as pg.QueryConfig)
      return rows.length || command === 'SELECT' ? rows : { [(command ?? 'nothing').toLowerCase()]: rowCount ?? 0 }
    })
  }

  /** The last actions, or with a number: takes that one back, except what somebody else did since. `stays` says what and whose. */
  history = (where: Where, most = 20): Promise<any[]> => this.#ask(where, `select action::text, min(at) as at, coalesce((select name from member where login = who), who) as who, through, count(*)::int as changes,
      left(string_agg(distinct case when before is null then 'added ' when after is null then 'removed ' else 'changed ' end || title, ', '), 300) as what
    from change group by action, change.who, through order by min(id) desc limit $1`, [most])
  undo(where: Where, action: string, through: string): Promise<Undone> {
    if (!/^\d+$/.test(action)) throw new Wrong('Give the number of an action, as `undo` lists them.')
    return this.#action(where, through, async (client) => {
      const answer = await takeBack(client, action)
      if (!answer) throw new Wrong(`There is no action ${action}. They are kept for 90 days.`)
      return answer
    }).catch((error) => {
      if (error instanceof KeyInIt) throw new Wrong(`${error.message} If that is in something that is gone, there is another way: the person makes a new key where the old one came from and puts it in the place of the old one on the page Keys. Then this can be undone.`)
      throw error
    })
  }
}

/** What would silently not work in the locked frame, told to who makes the page. */
function checkPage(html: string): void {
  const handler = /<[a-z][^>]*\s(on[a-z]+)\s*=/i.exec(html.replace(/<script[\s\S]*?<\/script>/gi, ''))?.[1]
  if (handler) throw new Wrong(`A page cannot use ${handler}="...". Use addEventListener in its script.`)
  if (/<(script|link|img|iframe)[^>]*\s(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html)) throw new Wrong('A page can load nothing from elsewhere. Put styles, scripts and pictures (as data:) in it.')
}

export class NotShared extends Wrong {}
const NOTHING = 'Nothing is shared with you. The owner of the main server can change that.'
/** Not let in at all, or not any more. */
const refused = (error: any) => /^(28000|28P01)$/.test(error?.code ?? '') || (error?.code === '42501' && /permission denied for database/.test(error.message))
/** What Postgres says about what was asked is of use to who asked. Everything else is a fault of ours. */
function plain(error: any): Error {
  if (error instanceof Wrong) return error
  if (error?.code === '23503' && /kind_fkey/.test(error.constraint ?? '')) return new Wrong('There is no such kind. `sql "select * from kind"` lists them.')
  if (error?.code === '23503' && /_(part_of|a|b)_fkey/.test(error.constraint ?? '')) return new Wrong('What this belongs to has just been removed.')
  if (/^(57014|55P03|40P01)$/.test(error?.code ?? '')) return new Busy(`The database is busy: ${error.message}`, error.code === '57014')
  // Of the classes: data that is wrong, a rule that is broken, a mistake in SQL, and what our own checks say.
  if (/^(22|23|25006|42|P0001)/.test(error?.code ?? '')) return new Wrong(error.message)
  return error
}
