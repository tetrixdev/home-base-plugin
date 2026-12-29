/** `home-base knowledge`: for Claude. It answers in JSON, or in one line what is wrong. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { text as all } from 'node:stream/consumers'
import { Keeper } from './keeper.ts'
import { NotShared, Wrong, type Given, type Knowledge, type Look, type Where } from './knowledge.ts'
import { backupsOf } from './kept-postgres.ts'
import { openKnowledge, sharedElsewhere } from './knowledge-room.ts'
import { Postgres } from './postgres.ts'

export const HELP = `home-base knowledge ... (--shared: in what is shared with the family; without it: only yours)
  find [words] [--kind recipe] [--id 12]   looks in both, with parts and links
  save [--shared] <<'E'                    JSON: an item or a list of them. With an id: changes only what is given
      {"kind": "list", "title": "Groceries", "parts": [{"kind": "entry", "title": "milk", "data": {"amount": 2, "unit": "l"}}],
       "links": [{"to": 12, "word": "for"}]}   also: "text", "part_of": 12, and null takes a field away
  remove 12 13 [--shared]                  with its parts
  page FILE.html [--id 12] [--shared]      saves a page; page get 12 shows its HTML
  undo [ACTION] [--shared]                 without a number: the last actions. What others did since stays
  sql "select ..." [--shared]              one statement; tables: kind (its fields), item, link, change
  backup                                   one now, besides those that home base makes; says its folder
  restore FOLDER own | shared              puts a backup back; folders: undo cannot go back this far`
const THROUGH = 'Claude or the command'

export async function knowledge(dataFolder: string, args: string[], site: string, look: Look): Promise<number> {
  const options: Record<string, string> = {}
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const [, name] = /^--(shared|kind|id)$/.exec(args[i]!) ?? []
    if (!name) rest.push(args[i]!)
    else options[name] = name === 'shared' ? 'yes' : args[++i] ?? ''
  }
  const [what = 'help', ...given] = rest
  const where: Where = options.shared ? 'shared' : 'own'
  const say = (value: unknown) => console.log(JSON.stringify(value, (_, each) => each ?? undefined))
  const number = (value: string | undefined) => {
    if (!/^\d+$/.test(value ?? '')) throw new Wrong(`"${value ?? ''}" is not the number of an item.`)
    return Number(value)
  }
  const address = (id: number, there = where) => `${site}/page#${there === 'shared' ? 'shared-' : ''}${id}`
  const known = openKnowledge(dataFolder, look)
  if (what === 'help' || !known) {
    console.log(known ? HELP : 'Knowledge is not on. Turn it on with: ./home-base knowledge on, and restart home base.')
    return known ? 0 : 1
  }
  const does: Record<string, (one: Knowledge) => Promise<unknown>> = {
    async find(one) {
      const asked = { kind: options.kind ?? null, id: options.id === undefined ? null : number(options.id) }
      const look = async (there: Where) => (await one.find(there, given.flatMap((words) => words.split(/\s+/)).filter(Boolean), asked)).map((item) => ({ where: there, ...item, ...(item.kind === 'page' && { address: address(item.id, there) }) }))
      if (options.shared) return look('shared')
      return [...await look('own'), ...await look('shared').catch((error) => { if (error instanceof NotShared) return []; throw error })]
    },
    async save(one) {
      let items: Given | Given[]
      try { items = JSON.parse(given[0] ?? await all(process.stdin)) } catch (error) { throw new Wrong(`This is not JSON: ${(error as Error).message}`) }
      return one.save(where, [items].flat(), THROUGH)
    },
    async remove(one) {
      if (!given.length) throw new Wrong('Give the numbers of what to remove.')
      await one.remove(where, given.map(number), THROUGH)
      return { removed: given.length }
    },
    async page(one) {
      if (given[0] === 'get') {
        const [page] = await one.items(where, { kind: 'page', id: number(given[1]) }, null)
        if (!page) throw new Wrong('There is no such page.')
        return page.text
      }
      if (!given[0]) throw new Wrong('Give the file with the HTML.')
      let html: string
      try { html = readFileSync(resolve(process.env.HOME_BASE_FROM ?? '.', given[0]), 'utf8') } catch { throw new Wrong(`The file ${given[0]} cannot be read.`) }
      const title = /<title>([^<]+)<\/title>/i.exec(html)?.[1]?.trim()
      const says = (name: string) => {
        const found = new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(html)?.[1]
        if (found === undefined) return undefined
        const uses: Record<string, string> = Object.fromEntries(found.split(',').map((each) => each.trim().split(/\s+/)).map(([how = '', kind = '']) => [kind, how]))
        if (Object.entries(uses).some(([kind, how]) => !kind || (how !== 'read' && how !== 'change'))) throw new Wrong(`Write it like this: <meta name="${name}" content="read list, change entry">`)
        return uses
      }
      const [uses, shared] = [says('uses'), says('uses-shared')]
      if (!title || (!uses && !shared)) throw new Wrong('A page needs a <title>, and <meta name="uses" content="read list, change entry"> with the kinds it uses. For what is shared, in a page of your own: "uses-shared".')
      const page: Given = { title, text: html, data: { uses: uses ?? {}, shared: shared ?? null } }
      const { ids: [id] } = await one.save(where, [options.id === undefined ? { ...page, kind: 'page' } : { ...page, id: number(options.id) }], THROUGH)
      return { id, address: address(id!) }
    },
    undo: (one) => given[0] ? one.undo(where, given[0], `undo of ${given[0]}`) : one.history(where),
    sql: (one) => one.sql(where, given.join(' '), THROUGH),
    backup: () => new Keeper(new Postgres(dataFolder)).backUp(backupsOf(dataFolder)),
    async restore() {
      const [folder = backupsOf(dataFolder), name] = given
      if (name !== 'own' && name !== 'shared') throw new Wrong(`Give the folder of a backup, in ${backupsOf(dataFolder)}, and own or shared.`)
      if (name === 'shared' && sharedElsewhere()) throw new Wrong('What is shared is kept by the main server, and so are its backups.')
      const keys = await new Keeper(new Postgres(dataFolder)).restore(folder, name, look)
      return { restored: name, ...(keys.length && { keys: `Keys of the person stand in it: ${keys.join('; ')}. Tell them: take them out there, and make a new key where each came from, because the history and the backups keep the old one.` }) }
    },
  }
  try {
    if (!Object.hasOwn(does, what)) throw new Wrong(`There is no "${what}".\n${HELP}`)
    const answer = await does[what]!(known)
    if (typeof answer === 'string') console.log(answer)
    else say(answer)
    return 0
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException
    console.error(code === 'ENOENT' || code === 'ECONNREFUSED' ? 'Home base is not running, and the database runs with it.' : message)
    return 1
  } finally {
    await known.close()
  }
}
