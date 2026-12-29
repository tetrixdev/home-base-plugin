/**
 * What /page asks for a small page. Which database such a page reaches, and which kinds in it,
 * follows from the page itself as it is kept, never from what the browser says about it.
 */
import type { Route } from './app.ts'
import { Busy, NotShared, NotYet, Wrong, type Given, type Item, type Knowledge, type May, type Ref, type Where } from './knowledge.ts'
import { Refusal } from './refusal.ts'

type Body = Record<string, unknown>
const MOST_AT_ONCE = 200

/** From what the page says it uses: {"list": "read", "entry": "change"}. A page never reaches a page. */
function may(uses: unknown): NonNullable<May> {
  const named = Object.entries(uses && typeof uses === 'object' ? uses : {}).filter(([kind]) => kind !== 'page')
  const which = (how: string) => named.filter(([, said]) => said === how).map(([kind]) => kind)
  return { reads: which('read'), changes: which('change') }
}
/** A shared page can be made by anybody in the family, so it gets only what is shared, whoever opens it. */
const reach = (where: Where, { data }: Item): Partial<Record<Where, NonNullable<May>>> =>
  where === 'shared' ? { shared: may(data.uses) } : { own: may(data.uses), ...(data.shared && { shared: may(data.shared) }) }

export function pageRoutes(ready: () => Knowledge): Record<string, Route> {
  /** In words for the person, instead of "something went wrong". */
  const told = async <T>(work: (knowledge: Knowledge) => Promise<T>): Promise<T> => {
    try {
      return await work(ready())
    } catch (error) {
      if (error instanceof Busy) throw new Refusal(error.slow ? 500 : 503, error.message)
      if (error instanceof Wrong) throw new Refusal(400, error.message)
      if (/ECONNREFUSED|ECONNRESET|EPIPE|ENOENT|terminat|timeout|57P0|53300/.test(`${(error as any)?.code} ${(error as Error)?.message}`)) throw new Refusal(503, 'The database does not answer now.')
      throw error
    }
  }
  async function pageOf(knowledge: Knowledge, { page }: Body): Promise<{ where: Where; item: Item; through: string }> {
    const { where, id } = (page ?? {}) as Body
    if ((where !== 'own' && where !== 'shared') || !Number.isSafeInteger(id)) throw new Wrong('Not possible.')
    const [item] = await knowledge.items(where, { id, kind: 'page' }, null)
    if (!item) throw new Wrong('This page is not here any more.')
    return { where, item, through: `page ${id} "${item.title}", by ${item.by}` }
  }
  /** The database that is asked for, if this page reaches it. */
  async function allowed(knowledge: Knowledge, body: Body) {
    const { where, item, through } = await pageOf(knowledge, body)
    const wanted = body.where === undefined ? where : body.where === 'own' || body.where === 'shared' ? body.where : null
    const mayThere = wanted && reach(where, item)[wanted]
    if (!mayThere) throw new Wrong(`This page does not use what is ${wanted === 'shared' ? 'shared' : 'only yours'}.`)
    return { where: wanted, may: mayThere, through }
  }
  const several = (value: unknown): unknown[] => {
    if (!Array.isArray(value) || value.length > MOST_AT_ONCE) throw new Wrong(`Give a list of ${MOST_AT_ONCE} at most.`)
    return value
  }
  return {
    'GET /api/pages': {
      run: () => told(async (knowledge) => {
        const list = async (where: Where) => (await knowledge.items(where, { kind: 'page' }, null)).map(({ id, title, by }) => ({ where, id, title, by }))
        return { pages: [...await list('own'), ...await list('shared').catch((error) => { if (error instanceof NotShared || error instanceof NotYet) return []; throw error })] }
      }),
    },
    'POST /api/pages/open': {
      run: ({ body }) => told(async (knowledge) => {
        const { where, item } = await pageOf(knowledge, body)
        const { title, text, changed_at: at, by } = item
        return { title, html: text, at, by, reaches: Object.keys(reach(where, item)) }
      }),
    },
    'POST /api/pages/items': {
      byItself: true,
      run: ({ body }) => told(async (knowledge) => {
        const { where, may } = await allowed(knowledge, body)
        return { items: await knowledge.items(where, (body.ask ?? {}) as Body, may) }
      }),
    },
    'POST /api/pages/save': {
      run: ({ body }) => told(async (knowledge) => {
        const { where, may, through } = await allowed(knowledge, body)
        return knowledge.save(where, several(body.items) as Given[], through, may)
      }),
    },
    'POST /api/pages/remove': {
      run: ({ body }) => told(async (knowledge) => {
        const { where, may, through } = await allowed(knowledge, body)
        await knowledge.remove(where, several(body.ids) as Ref[], through, may)
      }),
    },
    // Asked every few seconds: did anything change, and is the page itself still the same?
    'POST /api/pages/latest': {
      byItself: true,
      run: ({ body }) => told(async (knowledge) => {
        const { where, item } = await pageOf(knowledge, body)
        const now: Record<string, unknown> = { at: item.changed_at }
        for (const each of Object.keys(reach(where, item)) as Where[]) now[each] = await knowledge.latest(each)
        return now
      }),
    },
  }
}
