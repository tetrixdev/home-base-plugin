/** Undo: an action goes back, and what somebody else did since stays, is said, and is not lost. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Item, Knowledge } from '../src/knowledge.ts'
import { family, straight } from './databases.ts'

type Fields = Record<string, unknown>
type Items = Map<number, Fields>
/** Of links: from, to and word. */
interface State { items: Items; links: Set<string> }
/** What one action did, taken from what was there before and after, not from the history that undo itself reads. */
interface Did { who: string; action: string; added: Items; removed: Items; linked: string[]; unlinked: string[]; changed: Map<number, { before: Fields; after: Fields }> }

const all = async (one: Knowledge): Promise<State> => ({
  items: new Map((await one.items('shared', {}, null)).map((item: Item) =>
    [item.id, { title: item.title, text: item.text, part_of: item.part_of, ...Object.fromEntries(Object.entries(item.data).map(([name, value]) => [`data.${name}`, value])) }])),
  links: new Set((await one.sql('shared', 'select a, b, word from link', '') as { a: number; b: number; word: string }[]).map(({ a, b, word }) => JSON.stringify([a, b, word]))),
})
const ends = (link: string) => JSON.parse(link).slice(0, 2) as number[]
const last = async (one: Knowledge): Promise<string> => (await one.history('shared', 1))[0]?.action
const plain = ({ items, links }: State) => ({ items: [...items].sort(([a], [b]) => a - b), links: [...links].sort() })

function between(who: string, action: string, before: State, after: State): Did {
  const changed: Did['changed'] = new Map()
  for (const [id, was] of before.items) {
    const is = after.items.get(id)
    const names = is ? [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((name) => was[name] !== is[name]) : []
    if (names.length) changed.set(id, { before: Object.fromEntries(names.map((name) => [name, was[name]])), after: Object.fromEntries(names.map((name) => [name, is![name]])) })
  }
  const only = (one: Items, other: Items): Items => new Map([...one].filter(([id]) => !other.has(id)))
  return { who, action, added: only(after.items, before.items), removed: only(before.items, after.items), changed, linked: [...after.links].filter((link) => !before.links.has(link)), unlinked: [...before.links].filter((link) => !after.links.has(link)) }
}
/** The rule itself. Also whether something had to stay. */
function shouldBe(now: State, undone: Did, since: Did[], before: Did[], who: string): { state: State; stays: boolean } {
  const links = new Set(now.links)
  const state: Items = new Map([...now.items].map(([id, fields]) => [id, { ...fields }]))
  let stays = false
  // Only who takes back an action of their own can lose what they did since.
  const their = (did: Did) => did.who !== undone.who || did.who !== who
  const theirs = since.filter(their)
  // What was not there by this action, but is in what it added, may be older than it: then whatever others ever did to it counts.
  const ever = [...before.filter(their), ...theirs]
  const counts = (id: number) => undone.added.has(id) ? theirs : ever
  for (const [id, was] of [...undone.removed].sort(([a], [b]) => a - b)) {
    if (state.has(id)) continue
    if (was.part_of !== null && !state.has(was.part_of as number)) stays = true
    else state.set(id, { ...was })
  }
  for (const [id, { before }] of undone.changed) {
    const fields = state.get(id)
    if (!fields) { stays = true; continue }
    for (const [name, value] of Object.entries(before)) {
      if (theirs.some(({ changed }) => { const one = changed.get(id); return one && name in one.after })) stays = true
      else if (value === undefined) delete fields[name]
      else fields[name] = value
    }
  }
  for (const link of undone.unlinked) if (ends(link).every((id) => state.has(id))) links.add(link); else stays = true
  for (const link of undone.linked) if (theirs.some(({ linked }) => linked.includes(link))) stays = true; else links.delete(link)
  const touched = (id: number): boolean => counts(id).some(({ added, changed, linked }) => added.has(id) || changed.has(id) || linked.some((link) => links.has(link) && ends(link).includes(id)))
    || [...state].some(([part, fields]) => fields.part_of === id && touched(part))
  const go = (id: number) => { state.delete(id); for (const [part, fields] of [...state]) if (fields.part_of === id) go(part) }
  const kept = new Set([...undone.added.keys()].filter((id) => state.has(id) && touched(id)))
  for (const id of undone.added.keys()) if (state.has(id) && !kept.has(id)) go(id)
  return { state: { items: state, links: new Set([...links].filter((link) => ends(link).every((id) => state.has(id)))) }, stays: stays || kept.size > 0 }
}

test('undo: in any order, of two people, only what nobody else went on with goes back, and the rest is said', { timeout: 60_000 }, async (t) => {
  const { owner, anna } = await family(t)
  const people: [string, Knowledge][] = [['Owner', owner], ['Anna', anna]]
  const seed = Number(process.env.SEED ?? Date.now() % 1_000_000)
  let next = seed
  const random = (below: number) => { next = (next * 48271 + 11) % 2147483647; return next % below }
  const one = <T>(from: T[]): T => from[random(from.length)]!
  const done: Did[] = []
  const told: string[] = []
  let now: State = { items: new Map(), links: new Set() }
  for (let step = 0; step < Number(process.env.STEPS ?? 400); step++) {
    const [who, person] = one(people)
    // Only the newest few, so that the two get in each other's way.
    const near = [...now.items].sort(([a], [b]) => a - b).slice(-4)
    const lists = [...now.items].filter(([, { part_of: part }]) => part === null).map(([id]) => id).sort((a, b) => a - b).slice(-3)
    const what = random(13)
    let expected: ReturnType<typeof shouldBe> | null = null
    let answer: any
    if (what < 2 || !lists.length) await person.save('shared', [{ kind: 'list', title: `list ${step}`, parts: [{ kind: 'entry', title: `entry ${step}` }] }], '')
    else if (what < 4) await person.save('shared', [{ kind: 'entry', title: `entry ${step}`, part_of: one(lists) }], '')
    else if (what < 7) {
      const [id, { part_of: part }] = one(near)
      await person.save('shared', [{ id, ...one<object>([{ title: `title ${step}` }, ...(part === null ? [{ text: `text ${step}` }] : [{ data: { amount: step } }, { data: { done: step % 2 === 0 } }])]) }], '')
    } else if (what < 8) await person.remove('shared', [one(near)[0]], '')
    else if (what < 10) {
      const [from, to] = [one(lists), one(lists)]
      const there = [...now.links]
      if (there.length && random(3) === 0) { const [a, b, word] = JSON.parse(one(there)); await person.sql('shared', `delete from link where a = ${a} and b = ${b} and word = '${word}'`, '') }
      else if (from !== to) await person.save('shared', [{ id: from, links: [{ to, word: one(['for', 'with']) }] }], '')
    } else {
      const back = done.length - 1 - random(Math.min(6, done.length))
      expected = shouldBe(now, done[back]!, done.slice(back + 1), done.slice(0, back), who)
      answer = await person.undo('shared', done[back]!.action, '')
      told.push(`${step}: ${who} takes back ${done[back]!.action}: ${JSON.stringify(answer)}`)
    }
    const after = await all(owner)
    const action = await last(owner)
    const where = `SEED=${seed}\n${told.slice(-12).join('\n')}`
    if (expected) {
      assert.deepEqual(plain(after), plain(expected.state), where)
      assert.equal(Boolean(answer.stays), expected.stays, `what stays is said: ${where}`)
    }
    if (action !== done.at(-1)?.action) {
      const did = between(who, action, now, after)
      done.push(did)
      if (!expected) told.push(`${step}: ${who} did ${action}: ${JSON.stringify({ added: [...did.added], removed: [...did.removed.keys()], changed: [...did.changed], linked: did.linked, unlinked: did.unlinked })}`)
    }
    now = after
  }
})

test('undo: it says whose it is, what went along, and what was moved comes back', async (t) => {
  const { owner, anna, login } = await family(t)
  const added = async (person: Knowledge, title: string, parts: object[] = []) => {
    const { ids: [id] } = await person.save('shared', [{ kind: 'list', title, parts } as any], '')
    return { id: id!, action: await last(owner) }
  }
  const groceries = await added(owner, 'Groceries')
  await anna.save('shared', [{ kind: 'entry', title: 'milk', part_of: groceries.id }], '')
  assert.match((await owner.undo('shared', groceries.action, '')).stays!, /Anna.*"Groceries"/)

  // A field that was changed again since: by somebody else, and by whose action it was when somebody else takes that back.
  const rename = async (person: Knowledge, title: string) => { await person.save('shared', [{ id: groceries.id, title }], ''); return last(owner) }
  const first = await rename(owner, 'Food')
  await rename(owner, 'Shopping')
  assert.match((await anna.undo('shared', first, '')).stays!, /Owner.*"Shopping"/)
  const second = await rename(owner, 'Shop')
  await rename(anna, 'Groceries')
  assert.match((await owner.undo('shared', second, '')).stays!, /Anna.*"Groceries"/)
  assert.equal((await owner.items('shared', { id: groceries.id }, null))[0]!.title, 'Groceries')

  const chores = await added(owner, 'Chores')
  await owner.save('shared', [{ kind: 'entry', title: 'sweep', part_of: chores.id }], '')
  assert.match((await owner.undo('shared', chores.action, '')).along!, /"sweep"/)
  await owner.undo('shared', await last(owner), '')
  assert.deepEqual((await owner.items('shared', { part_of: chores.id }, null)).map(({ title }) => title), ['sweep'], 'an undo can be taken back')

  // A link that somebody made to it holds it too, and a link of the action itself goes.
  const [party, guests] = [await added(owner, 'Party'), await added(owner, 'Guests')]
  await anna.save('shared', [{ id: groceries.id, links: [{ to: party.id, word: 'for' }] }], '')
  assert.match((await owner.undo('shared', party.action, '')).stays!, /Anna/)
  assert.deepEqual((await owner.find('shared', ['Groceries']))[0].links.map(({ title }: any) => title), ['Party'])
  assert.deepEqual(await owner.undo('shared', guests.action, ''), { undone: 1 })

  // One action puts something in a new list and removes that list.
  const [milk] = await owner.items('shared', { part_of: groceries.id }, null)
  await straight(login.shared!, `insert into item (kind, title) values ('list', 'Box'); update item set part_of = (select id from item where title = 'Box') where id = ${milk!.id}; delete from item where title = 'Box'`)
  assert.equal((await owner.items('shared', { id: milk!.id }, null)).length, 0)
  await owner.undo('shared', await last(owner), '')
  assert.equal((await owner.items('shared', { id: milk!.id }, null))[0]?.title, 'milk')
})

test('undo: at the same moment as somebody else, both are told what became of it', async (t) => {
  const { owner, anna } = await family(t)
  for (let round = 0; round < 15; round++) {
    const { ids: [list] } = await owner.save('shared', [{ kind: 'list', title: `list ${round}` }], '')
    const action = await last(owner)
    const [undone, saved] = await Promise.allSettled([owner.undo('shared', action, ''), anna.save('shared', [{ kind: 'entry', title: 'milk', part_of: list! }], '')])
    assert.equal(undone.status, 'fulfilled')
    const there = (await owner.items('shared', { part_of: list }, null)).length === 1
    assert.equal(there, saved.status === 'fulfilled', 'what was saved is there, and what is not there was refused')
    if (there) assert.match((undone as any).value.stays, /Anna/)
  }
  const { ids: [twice] } = await owner.save('shared', [{ kind: 'list', title: 'twice' }], '')
  const action = await last(owner)
  const both = await Promise.all([owner.undo('shared', action, ''), anna.undo('shared', action, '')])
  assert.deepEqual(both.map(({ undone }) => undone).sort(), [0, 1])
  assert.equal((await owner.items('shared', { id: twice }, null)).length, 0)
})
