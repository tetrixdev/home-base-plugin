/**
 * Takes one action back, from the history that the database keeps. It never removes or overwrites what
 * somebody else did since: that stays, what can go back does, and the answer says what stayed and whose
 * it is. Whoever takes back an action of another person touches nothing that anybody did since, also
 * not that other person.
 */
import pg from 'pg'

type Json = Record<string, any>
type Table = 'item' | 'link' | 'kind'
interface Change { id: number; what: Table; before: Json | null; after: Json | null }
/** A change of another action. free: whoever undoes did both this and the action, and may lose it. */
interface Later extends Change { who: string; free: boolean }
interface Part { id: number; part_of: number | null; title: string }

const KEYS = { item: ['id'], link: ['a', 'b', 'word'], kind: ['name'] }
/** What a row still needs is gone, or something still needs it, or there is one already. */
const IN_THE_WAY = /^23/
const same = (one: Json, other: Json) => KEYS.link.every((key) => one[key] === other[key])

/** along: what else went, and stays: what did not go back. Each one line for the person. */
export interface Undone { undone: number; along?: string; stays?: string }
const some = (titles: string[]) => titles.slice(0, 5).map((title) => `"${title}"`).join(', ') + (titles.length > 5 ? ` and ${titles.length - 5} more` : '')

/** Null: there is no such action. */
export async function takeBack(client: pg.PoolClient, action: string): Promise<Undone | null> {
  const { rows } = await client.query('select id, what, before, after from change where action = $1::xid8 order by id desc', [action])
  return rows.length ? await new Undo(client, action, rows).all() : null
}

class Undo {
  #client: pg.PoolClient
  #action: string
  #rows: Change[]
  #added: Set<number>
  #removed: Map<number, Json>
  #stays = new Stays()
  #undone = 0
  /** What went because it was in something that went. Not of this action. */
  #along: string[] = []

  /** @param rows Of this action, the last first. */
  constructor(client: pg.PoolClient, action: string, rows: Change[]) {
    this.#client = client
    this.#action = action
    this.#rows = rows
    const items = rows.filter(({ what }) => what === 'item')
    this.#added = new Set(items.filter(({ before }) => !before).map(({ after }) => after!.id))
    this.#removed = new Map(items.filter(({ before, after }) => !after && !this.#added.has(before!.id)).map(({ before }) => [before!.id, before!]))
  }
  async all(): Promise<Undone> {
    const of = (table: Table, side: 'before' | 'after') => this.#rows.filter((row) => row.what === table && row[side])
    for (const { before, after } of of('kind', 'before')) if (!after) this.#undone += await this.#put('kind', before!) || 0
    // What was removed comes back, with what it was in first.
    const back = new Set<number>()
    for (const item of this.#removed.values()) await this.#bringBack(item, back)
    for (const row of this.#rows) if (row.before && row.after && row.what !== 'link' && !(row.what === 'item' && this.#added.has(row.before.id))) await this.#changeBack(row)
    // A link has no fields, so a changed one is one that went and one that came.
    for (const { before } of of('link', 'before')) {
      const done = await this.#put('link', before!)
      if (done === false) this.#stays.add('a link', 'removed', [await this.#whoRemoved(before!.a) ?? await this.#whoRemoved(before!.b)])
      else this.#undone += done
    }
    for (const { id, after } of of('link', 'after')) {
      const by = (await this.#others('link', [after!.a])).filter((one) => one.id > id && !one.free && one.after && same(one.after, after!))
      if (by.length) this.#stays.add('a link', 'changed', by.map(({ who }) => who))
      else this.#undone += (await this.#client.query('delete from link where a = $1 and b = $2 and word = $3', [after!.a, after!.b, after!.word])).rowCount ?? 0
    }
    await this.#removeAdded()
    for (const { before, after } of of('kind', 'after')) {
      if (before) continue
      const done = await this.#tried('delete from kind where name = $1', [after!.name])
      if (done === false) this.#stays.add(`the kind ${after!.name}`, 'changed', [])
      else this.#undone += done
    }
    return { undone: this.#undone, ...(this.#along.length && { along: `Went along, because it was in it: ${some(this.#along)}.` }), ...(this.#stays.any && { stays: this.#stays.toString() }) }
  }

  /** False when something is in the way. Then nothing of it happened, and the rest goes on. */
  async #tried(sql: string, values: unknown[]): Promise<number | false> {
    await this.#client.query('savepoint one')
    try {
      const { rowCount } = await this.#client.query(sql, values)
      await this.#client.query('release savepoint one')
      return rowCount ?? 0
    } catch (error) {
      if (!IN_THE_WAY.test((error as { code?: string }).code ?? '')) throw error
      await this.#client.query('rollback to savepoint one')
      return false
    }
  }
  #put = (table: Table, row: Json) => this.#tried(`insert into ${table} select * from jsonb_populate_record(null::${table}, $1) on conflict (${KEYS[table].join(', ')}) do nothing`, [JSON.stringify(row)])

  async #bringBack(item: Json, back: Set<number>): Promise<void> {
    if (back.has(item.id)) return
    back.add(item.id)
    const around = this.#removed.get(item.part_of)
    if (around) await this.#bringBack(around, back)
    // Someone can have brought in the same thing again since. That one keeps the mark of where it came from.
    const taken = item.source !== null && (await this.#client.query('select from item where source = $1 and id <> $2', [item.source, item.id])).rowCount
    // In something that this action added and removed again: `#changeBack` puts it where it was before.
    const nowhere = this.#added.has(item.part_of)
    const done = await this.#put('item', { ...item, ...(taken && { source: null }), ...(nowhere && { part_of: null }) })
    if (done === false) this.#stays.add(item.title, 'removed', [await this.#whoRemoved(item.part_of)])
    else this.#undone += done
  }

  /** Each field by itself, and each one in `data` too. */
  async #changeBack({ id, what, before, after }: Change): Promise<void> {
    const key = KEYS[what][0]!
    const which = before![key]
    const { rows: [now] } = await this.#client.query(`select ${what === 'item' ? 'title' : 'name as title'} from ${what} where ${key} = $1 for update`, [which])
    if (!now) {
      if (!this.#removed.has(which)) this.#stays.add(before!.title ?? `${what} ${which}`, 'removed', [what === 'item' ? await this.#whoRemoved(which) : null])
      return
    }
    // Only real changes: when it was removed and brought back since, its fields are as they were.
    const later = (await this.#others(what, [which])).filter((one) => one.id > id && !one.free && one.before && one.after)
    /** Whether this may go back. Otherwise it is said whose it is now. */
    const free = (has: (row: Json) => boolean) => {
      const by = later.filter((one) => has(one.before!) || has(one.after!)).map(({ who }) => who)
      if (by.length) this.#stays.add(now.title, 'changed', by)
      return !by.length
    }
    let some = false
    for (const name of new Set([...Object.keys(before!), ...Object.keys(after!)])) {
      if (name === key) continue
      if (name === 'data') {
        const fields = Object.keys({ ...before!.data, ...after!.data }).filter((field) => free((row) => row.data && field in row.data))
        if (!fields.length) continue
        const old = Object.fromEntries(Object.entries(before!.data ?? {}).filter(([field]) => fields.includes(field)))
        await this.#client.query('update item set data = (data - $2::text[]) || $3::jsonb where id = $1', [which, fields, JSON.stringify(old)])
        some = true
      } else if (free((row) => name in row)) {
        const column = pg.escapeIdentifier(name)
        if (await this.#tried(`update ${what} set ${column} = (jsonb_populate_record(null::${what}, $2)).${column} where ${key} = $1`, [which, JSON.stringify(before)]) !== false) some = true
        else this.#stays.add(now.title, 'removed', [name === 'part_of' ? await this.#whoRemoved(before!.part_of) : null])
      }
    }
    if (some) this.#undone++
  }

  /** Removes what the action added, except what somebody else went on with, and what that is in. */
  async #removeAdded(): Promise<void> {
    const added = [...this.#added]
    if (!added.length) return
    // Locked, so that nobody adds to it between looking and removing. Whoever was doing so just now goes first.
    let all: Part[] = []
    for (let grew = true; grew;) {
      const { rows }: { rows: Part[] } = await this.#client.query(`with recursive inside as (select id from item where id = any($1) union select item.id from item join inside on item.part_of = inside.id)
        select id, part_of, title from item where id in (select id from inside) order by id for update`, [added])
      grew = rows.some(({ id }) => !all.some((one) => one.id === id))
      all = rows
    }
    const ids = all.map(({ id }) => id)
    /** Whose something is besides ours. Null: nobody knows, it is from before the history. */
    const kept = new Map<number, Set<string | null>>()
    const keep = (id: number, who: string | null) => kept.set(id, (kept.get(id) ?? new Set()).add(who))
    const history = await this.#others('item', ids)
    // Before this action added something, it was not there: what others did then is over, such as taking it back.
    const from = new Map(this.#rows.filter(({ what, before }) => what === 'item' && !before).reverse().map(({ id, after }) => [after!.id as number, id]))
    const since = (id: number, one: Later) => one.after !== null && one.id > (from.get(id) ?? 0)
    for (const id of ids) {
      const its = history.filter((one) => one.after?.id === id && since(id, one))
      for (const { free, who } of its) if (!free) keep(id, who)
      if (!this.#added.has(id) && !its.some(({ before }) => !before)) keep(id, null)
    }
    const { rows: links }: { rows: Json[] } = await this.#client.query('select a, b, word from link where a = any($1) or b = any($1)', [ids])
    // Not only who made a link last: whoever takes back a removal makes the links of others again.
    for (const one of links.length ? await this.#others('link', ids) : [])
      if (!one.free && one.after && links.some((link) => same(link, one.after!)))
        for (const end of [one.after.a, one.after.b]) if (ids.includes(end) && since(end, one)) keep(end, one.who)
    const around = new Map(all.map(({ id, part_of: part }) => [id, part]))
    for (const [id, who] of [...kept])
      for (let up = around.get(id), steps = 0; up && around.has(up) && steps < all.length; up = around.get(up), steps++) for (const one of who) keep(up, one)

    for (const { id, title } of all) if (this.#added.has(id) && kept.has(id)) this.#stays.add(title, 'changed', [...kept.get(id)!])
    const goes = added.filter((id) => around.has(id) && !kept.has(id))
    const going = new Set(goes)
    for (let grew = true; grew;) {
      grew = false
      for (const { id, part_of: part, title } of all) if (!going.has(id) && part && going.has(part)) { going.add(id); this.#along.push(title); grew = true }
    }
    await this.#client.query('delete from item where id = any($1)', [goes])
    this.#undone += goes.length
  }

  /** What other actions did with these. Of links: with one of these at an end. */
  async #others(table: Table, keys: (number | string)[]): Promise<Later[]> {
    const its = (key: string) => `(coalesce(after, before)->>'${key}')::bigint = any($1)`
    const which = { item: its('id'), link: `(${its('a')} or ${its('b')})`, kind: `coalesce(after, before)->>'name' = any($1)` }[table]
    return (await this.#client.query(`select id, what, before, after, coalesce((select name from member where login = who), who) as who,
        who = session_user and who = (select who from change where action = $2::xid8 limit 1) as free
      from change where what = '${table}' and ${which} and action not in ($2::xid8, pg_current_xact_id()) order by id`, [keys, this.#action])).rows
  }
  async #whoRemoved(id: number | null): Promise<string | null> {
    return id === null ? null : (await this.#others('item', [id])).filter(({ after }) => !after).at(-1)?.who ?? null
  }
}

/** What was not taken back, for the person: one line. */
class Stays {
  #all = { changed: new Map<string, Set<string | null>>(), removed: new Map<string, Set<string | null>>() }
  get any(): boolean { return this.#all.changed.size + this.#all.removed.size > 0 }
  add(title: string, why: 'changed' | 'removed', who: (string | null)[]): void {
    this.#all[why].set(title, new Set([...this.#all[why].get(title) ?? [], ...who]))
  }
  toString(): string {
    const titles = (all: Map<string, unknown>) => some([...all.keys()])
    const names = (all: Map<string, Set<string | null>>) => [...new Set([...all.values()].flatMap((who) => [...who]).map((who) => who ?? 'someone'))].join(' and ') || 'someone'
    const { changed, removed } = this.#all
    return [
      ...(changed.size ? [`Stays, because ${names(changed)} went on with it: ${titles(changed)}.`] : []),
      ...(removed.size ? [`Does not go back, because ${names(removed)} removed it or what it was in: ${titles(removed)}.`] : []),
    ].join(' ')
  }
}
