/** The chat without a browser: what the server keeps, sends and lets through, with a stand-in for `claude`. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test, type TestContext } from 'node:test'
import { PAGES_FOLDER } from '../src/for-claude.ts'
import { ChatPage } from './chat-page.ts'
import type { Section } from '../src/app.ts'
import type { Lends } from '../src/chat.ts'
import { readLimits } from '../src/secrets.ts'
import { SESSION_IDLE } from '../src/store.ts'
import { Browser, LivePage, setUpHome, start, tempFolder, until, type Home, frameOf } from './helpers.ts'

async function begin(t: TestContext, options = {}) {
  const { home, browser, laptop } = await setUpHome(t, { chat: true, ...options })
  return { home, browser, laptop, page: await ChatPage.open(browser) }
}
const read = (home: Home, name: string) => existsSync(join(home.userHome, name)) ? readFileSync(join(home.userHome, name), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []

describe('the chat', { concurrency: 6 }, () => {
test('a conversation: answers come live, in one process, without a flag about permissions', async (t) => {
  const { home, page } = await begin(t)
  page.say('hello')
  await page.sees('you said hello, after nothing')
  await page.rest()
  page.say('more')
  await page.sees('you said more, after hello')
  await page.rest()
  assert.deepEqual(page.texts('user'), ['hello', 'more'])
  assert.ok(page.messages.filter(({ type }) => type === 'add').length > 5, 'in pieces')
  assert.ok(page.all('claude').every(({ state }) => state === 'done'))
  assert.equal(page.state.conversation.title, 'hello')
  assert.equal(page.state.mode, 'auto')
  const starts = home.starts()
  assert.equal(starts.length, 1)
  // Everything but the words for Claude, and the hooks, which come to nothing without home base.
  const given = starts[0].args.filter((_: string, i: number, args: string[]) => args[i - 1] !== '--append-system-prompt')
    .map((arg: string, i: number, args: string[]) => args[i - 1] === '--settings' ? JSON.stringify({ ...JSON.parse(arg), hooks: 0 }) : arg)
  assert.ok(!given.some((arg: string) => /skip|permission-mode|allowed|bypass/i.test(arg)))
  assert.equal(starts[0].umask, 0o022, 'files Claude makes get the usual rights')
  assert.equal(statSync(join(home.folder, 'chat.sqlite')).mode & 0o777, 0o600)
})

/** Lets the garden show its cards, as the person does under "Outside tools". */
async function allowCards(page: ChatPage) {
  page.act('tools')
  await until(() => page.messages.some(({ type, servers }) => type === 'tools' && servers))
  page.act('card-server', { name: 'garden', may: true })
  await until(() => page.messages.some(({ type, servers }) => type === 'tools' && servers?.[0].cards))
}
test('a tool with a page of its own: only of a server that may, and it uses only what is for it', async (t) => {
  const { home, page, browser } = await begin(t)
  const ask = async (type: string, extra: object, from = page) => {
    const before = from.messages.length
    from.act(type, extra)
    const answer = { card: 'card', 'card-call': 'card-result' }[type] ?? 'tools'
    return until(() => from.messages.slice(before).find((one) => one.type === answer), `an answer to ${type}`)
  }
  // Not allowed yet: words only, and nothing of the page is kept.
  page.say('garden')
  await page.sees('garden shown')
  await page.rest()
  assert.equal(page.all('tool')[0].card, undefined)
  const kept = () => {
    const db = new DatabaseSync(join(home.folder, 'chat.sqlite'), { readOnly: true })
    try { return ['cards', 'card_pages'].map((table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n) } finally { db.close() }
  }
  assert.deepEqual(kept(), [0, 0])
  assert.ok(!existsSync(join(home.userHome, 'read')), 'its page is not even asked for')
  assert.ok(!page.messages.some(({ html }) => html))
  assert.deepEqual((await ask('tools', {})).servers, [{ name: 'garden', state: 'connected', tools: 3, cards: false }, { name: 'far', state: 'needs-auth', tools: 0 }])
  assert.equal((await ask('card-server', { name: 'garden', may: true })).servers[0].cards, true)
  page.say('garden')
  const item = await until(() => page.all('tool').find(({ card }) => card), 'a card')
  assert.equal(item.card, 'garden')
  assert.equal(item.html, undefined, 'the page itself only when it is asked for')
  const card = await ask('card', { item: item.id })
  assert.deepEqual([card.server, card.tool, card.input, card.result.structuredContent], ['garden', 'garden', { bed: 'south' }, { roses: 3, watered: 0 }])
  assert.deepEqual(card.reads, ['garden'], 'what it may use without a press')
  assert.match(card.html, /Water/)
  const call = (name: unknown, from = page, id = item.id) => ask('card-call', { item: id, call: 1, name, given: {} }, from)
  assert.equal((await call('water')).result.structuredContent.watered, 1)
  assert.equal((await call('water')).result.structuredContent.watered, 2, 'the same process')
  for (const name of ['dig', 'Bash', undefined]) assert.match((await call(name)).error, /may not use/)
  assert.equal(readFileSync(join(home.userHome, 'garden'), 'utf8'), 'water\nwater\n')
  assert.doesNotMatch(JSON.stringify(page.messages), /a-secret-key|server\.mjs/)

  // Not through another conversation, and not more often than a card needs.
  const other = await ChatPage.open(browser, { conversation: null })
  other.say('hello')
  await other.sees('you said hello')
  other.act('card-call', { item: item.id, call: 2, name: 'water', given: {} })
  assert.equal((await ask('card', { item: item.id }, other)).html, undefined)
  assert.ok(!other.messages.some(({ type }) => type === 'card-result'))
  let refused
  for (let i = 0; i < 130 && !refused; i++) refused = (await call('water')).error
  assert.match(refused, /Too many/)

  // Another server under the same name is not allowed with it.
  writeFileSync(join(home.userHome, 'other'), '')
  const asked = readFileSync(join(home.userHome, 'read'), 'utf8')
  assert.equal((await ask('tools', {})).servers[0].cards, false)
  assert.equal((await ask('card', { item: item.id })).html, undefined)
  page.say('garden')
  await until(() => page.all('tool').length === 3 && page.all('tool')[2].state === 'done')
  await page.rest()
  assert.equal(page.all('tool')[2].card, undefined)
  assert.equal(readFileSync(join(home.userHome, 'read'), 'utf8'), asked)
  rmSync(join(home.userHome, 'other'))
  await ask('tools', {})

  // Taken back: also what is there already is not shown any more.
  await ask('card-server', { name: 'garden', may: false })
  assert.equal((await ask('card', { item: item.id })).html, undefined)
  await ask('card-server', { name: 'garden', may: true })

  // Its page goes with the last conversation that shows it.
  assert.deepEqual(kept(), [1, 1])
  page.act('archive')
  const forGood = await page.delete()
  assert.deepEqual(kept(), [1, 1], 'it can come back')
  forGood()
  await until(() => kept().join() === '0,0', 'gone for good')
})

test('a key in the page of a card, and in what its tool answers, is not kept and reaches no page', async (t) => {
  const { home, page } = await begin(t)
  const key = `a'B"c${randomUUID()}`
  home.secrets.save('hetzner', key, readLimits({ to: [], runs: true, variable: 'TOKEN' }))
  writeFileSync(join(home.userHome, 'card.html'), `<p>the key is ${key}</p><p>Water</p>`)
  writeFileSync(join(home.userHome, 'garden-says'), ` with ${key}`)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  await allowCards(page)
  page.say('garden')
  const item = await until(() => page.all('tool').find(({ card }) => card), 'a card')
  page.act('card', { item: item.id })
  assert.match((await until(() => page.messages.find(({ type }) => type === 'card'))).html, /hidden: hetzner[^]*Water/)
  page.act('card-call', { item: item.id, call: 1, name: 'water', given: {} })
  assert.match(JSON.stringify((await until(() => page.messages.find(({ type }) => type === 'card-result'))).result), /water with \[hidden: hetzner/)
  await page.rest()
  assert.ok(!home.secrets.hider.findsIn(page.messages), 'to a page')
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'), { readOnly: true })
  t.after(() => db.close())
  for (const table of ['cards', 'card_pages', 'items']) assert.ok(!home.secrets.hider.findsIn(db.prepare(`SELECT * FROM ${table}`).all().map((row) => Object.values(row).map(String))), table)
})

test('a key in what a tool elsewhere says is not kept and reaches no page, also when the tool fails', async (t) => {
  const { home, page } = await begin(t)
  const key = `a'B"c${randomUUID()}`
  home.secrets.save('hetzner', key, readLimits({ to: [], runs: true, variable: 'TOKEN' }))
  // The second time the text is cut off in the middle of the key.
  const says = [`no garden for ${key} here`, `${'x'.repeat(3980)}${key}`]
  for (const [i, [how, text]] of [['fails', says[0]!], ['fails', says[1]!], ['works', says[0]!]].entries()) {
    writeFileSync(join(home.userHome, 'far-says'), text!)
    page.say(`remote ${how}`)
    const item = await until(() => page.all('tool').length === i + 1 && page.all('tool')[i]!.state !== 'running' && page.all('tool')[i], 'an outcome')
    assert.equal(item.state, how === 'fails' ? 'failed' : 'done')
    assert.match(item.output, /\[hidden/)
    // Also no half of it, which hiding would no longer know.
    assert.ok(!item.output.includes(key.slice(0, 8)), 'a piece of the key')
    await page.rest()
  }
  assert.ok(!home.secrets.hider.findsIn(page.messages), 'to a page')
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.ok(!home.secrets.hider.findsIn(db.prepare('SELECT * FROM items').all().map((row) => Object.values(row).map(String))), 'kept')
})

test('a key in the words of Claude itself about what went wrong is not kept, also not a piece of it where they are cut', async (t) => {
  const { home, page } = await begin(t)
  const key = randomUUID()
  home.secrets.save('hetzner', key, readLimits({ to: [], runs: true, variable: 'TOKEN' }))
  // Each kind of note is cut somewhere else. The last of these: what it says at its end is more than home base keeps of that.
  const cases: [string, number, number][] = [['warns', 290, 600], ['breaks', 590, 1000], ['ends', 290, 600], ['ends', 50, 1990]]
  for (const [i, [how, before, after]] of cases.entries()) {
    writeFileSync(join(home.userHome, 'complaint'), `${'x'.repeat(before)}${key}${'y'.repeat(after)}`)
    page.say(`complains ${how}`)
    await until(() => page.texts('note').length > i, how)
    const note = page.texts('note')[i]!
    assert.match(note, /[xy]{100}/)
    for (const piece of [key.slice(0, 8), key.slice(-8)]) assert.ok(!note.includes(piece), `${how}: a piece of the key`)
    await page.rest()
  }
  assert.ok(!home.secrets.hider.findsIn(page.messages), 'to a page')
})

test('a call is told of what was said before without the keys, also not a piece of one where a long message is cut', async (t) => {
  let chat: Lends | undefined
  const { home, page } = await begin(t, { change: (all: Section[]) => { chat = all.find(({ id }) => id === 'chat')!.live as unknown as Lends; return all } })
  const key = randomUUID()
  // Said before it was kept as a key. Of a long message the first 1200 signs go along.
  page.say(`${'x'.repeat(1190)}${key}${'y'.repeat(2000)}`)
  await page.sees('you said x')
  await page.rest()
  home.secrets.save('hetzner', key, readLimits({ to: [], runs: true, variable: 'TOKEN' }))
  const lent = await chat!.lend(home.owner.id, page.conversation!, true, { group: null, folder: null, mode: null }, { hangUp: async () => {}, changed: () => {} })
  assert.ok(typeof lent !== 'string', 'lent')
  const told = lent.about.before
  lent.hungUp(null)
  assert.match(told, /Person: x{1190}\[hidden/)
  assert.ok(!told.includes(key.slice(0, 8)), 'a piece of the key')
})

test('a server shows no card until that is allowed: the text of the tool, and nothing of its page', async (t) => {
  const { home, page } = await begin(t)
  page.say('garden')
  await page.sees('garden shown')
  await page.rest()
  const [tool] = page.all('tool')
  assert.deepEqual([tool.output, tool.state, tool.card], ['words for Claude', 'done', undefined])
  page.act('card', { item: tool.id })
  page.act('card-call', { item: tool.id, call: 1, name: 'water', given: {} })
  page.act('tools')
  await until(() => page.messages.some(({ type }) => type === 'tools'))
  assert.equal(page.messages.findLast(({ type }) => type === 'tools').servers.find(({ name }: any) => name === 'garden').cards, false)
  assert.ok(!page.messages.some(({ type, html }) => html || type === 'card-result'))
  assert.ok(!existsSync(join(home.userHome, 'garden')))
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'), { readOnly: true })
  assert.deepEqual(['cards', 'card_pages'].map((table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n), [0, 0])
  db.close()
})

test('a card from before a restart still shows, and says why its buttons do not work', async (t) => {
  const { home, page, laptop } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await allowCards(page)
  page.say('garden')
  const item = await until(() => page.all('tool').find(({ card }) => card), 'a card')
  await page.rest()
  await home.stop()
  const again = await start(t, { chat: true, place: home.place })
  const browser = new Browser(again)
  await browser.signIn(laptop)
  const back = await ChatPage.open(browser)
  back.act('card', { item: item.id })
  assert.match((await until(() => back.messages.find(({ type }) => type === 'card'))).html, /Water/)
  back.act('card-call', { item: item.id, call: 1, name: 'water', given: {} })
  assert.match((await until(() => back.messages.find(({ type }) => type === 'card-result'))).error, /from earlier/)
})

test('a page that comes back gets what it missed, and nothing twice', async (t) => {
  const { page, browser } = await begin(t)
  page.say('long')
  await page.sees('word3 ')
  const fresh = await ChatPage.open(browser)
  await fresh.sees('word10 ')
  const newest = Math.max(...[...page.items.values()].map(({ seq }) => seq))
  page.socket.terminate()
  const back = await ChatPage.open(browser, { conversation: fresh.conversation, since: newest })
  await back.sees('word20 ')
  back.act('stop')
  await fresh.rest()
  await back.rest()
  assert.equal(back.all('claude')[0].text, fresh.all('claude')[0].text)
  assert.equal(back.texts('user').length <= 1, true)
})

test('the same message twice is one message, also in a conversation it began', async (t) => {
  const { home, page, browser } = await begin(t)
  const id = page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  const other = await ChatPage.open(browser)
  other.say('hello', id, page.conversation!)
  await until(() => other.messages.some(({ type }) => type === 'said'))
  await page.rest()
  assert.equal(page.texts('user').length, 1)
  assert.deepEqual(read(home, 'said'), ['hello'])
})

test('said while Claude writes: it waits until it is read, can be taken back, and the rest is read together', async (t) => {
  const { home, page } = await begin(t)
  page.say('late one')
  page.say('two')
  page.say('three')
  page.say('four')
  const three = await until(() => page.all('user').find(({ text, state }) => text === 'three' && state === 'waiting'))
  page.act('cancel', { item: three.id })
  await page.sees('you said two\nfour, after late one')
  assert.deepEqual(read(home, 'said'), ['late one', 'two\nfour'])
  await page.rest()
  assert.deepEqual([...page.items.values()].sort((a, b) => a.place - b.place).map(({ kind, text }) => `${kind} ${text.split(',')[0]}`),
    ['user late one', 'claude you said late one', 'user two', 'user four', 'claude you said two\nfour'])
})

test('said while Claude works: read after the step, in the same turn, and only then does the page say so', async (t) => {
  const { home, page } = await begin(t)
  const go = join(home.userHome, 'go')
  page.say('holds 2')
  await until(() => page.state.doing === 'working')
  const from = page.messages.length
  page.say('look at the roses too')
  page.say('/context')
  const said = await until(() => page.all('user').find(({ text, given }) => text.startsWith('look') && given))
  await until(() => page.texts('user').includes('/context'))
  assert.equal(page.items.get(said.id).state, 'waiting', 'Claude has it, and did not read it yet')
  writeFileSync(go, '')
  await page.sees('you said /context')
  // In the order in which the page was told, however quickly it went: read, then the rest of the answer, and only then done.
  const told = page.messages.slice(from)
  const isRead = told.findIndex(({ type, items }) => type === 'items' && items.some(({ id, state }: any) => id === said.id && state === 'sent'))
  const answers = told.findIndex(({ type, items }) => type === 'items' && items.some(({ kind }: any) => kind === 'claude'))
  const done = told.findIndex(({ type, doing }) => type === 'state' && doing === 'idle')
  assert.ok(isRead >= 0 && isRead < answers && (done < 0 || answers < done), `Claude is not done yet: ${JSON.stringify([isRead, answers, done])}`)
  assert.deepEqual(read(home, 'picked up'), ['look at the roses too'])
  assert.deepEqual(read(home, 'said'), ['holds 2', '/context'], 'a command is a turn of its own')
  assert.deepEqual([...page.items.values()].sort((a, b) => a.place - b.place).map(({ kind }) => kind).join(' '), 'user tool user claude user claude', 'it stands where Claude read it')

  // Read already: then it cannot be taken back, and the page does not say that it was.
  await page.rest()
  rmSync(go)
  page.say('holds 1')
  await until(() => page.state.doing === 'working')
  page.say('just read this')
  const late = await until(() => page.all('user').find(({ text, state }) => text === 'just read this' && state === 'waiting'))
  page.act('cancel', { item: late.id, change: true })
  await until(() => page.messages.some(({ type }) => type === 'late'), 'it says that it is too late')
  writeFileSync(go, '')
  await until(() => page.items.get(late.id)?.state === 'sent')
  assert.ok(!page.messages.some(({ type }) => type === 'back'))
  assert.deepEqual(read(home, 'picked up'), ['look at the roses too', 'just read this'])
  // One that a hook of the person drops does not wait for ever.
  await page.rest()
  rmSync(go)
  page.say('holds 1')
  await until(() => page.state.doing === 'working')
  page.say('forbidden words')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  writeFileSync(go, '')
  await page.rest()
  assert.equal(page.all('user').find(({ text }) => text === 'forbidden words').state, 'unsent')
})

test('a hook of the person stops one or more messages, alone, together or during work: each is read or back, and nothing waits', async (t) => {
  const { home, page } = await begin(t)
  let all = 0
  for (const [first, ...rest] of [['forbidden a'], ['forbidden b', 'forbidden c'], ['forbidden d', 'fine e'], ['fine f', 'forbidden g', 'fine h'], ['takes 300', 'forbidden i', 'fine j', 'forbidden k']]) {
    page.say(first!)
    if (first!.startsWith('takes')) await until(() => page.state.doing === 'working')
    for (const text of rest) page.say(text)
    all += 1 + rest.length
    await until(() => page.all('user').length === all && page.all('user').every(({ state }) => state !== 'waiting') && page.state.doing === 'idle', `the end of ${first} ${rest}`)
  }
  const got = read(home, 'picked up').join('\n') + [...page.all('claude')].map(({ text }) => text).join('\n')
  for (const { text, state } of page.all('user')) {
    if (text.startsWith('forbidden')) assert.equal(state, 'unsent', text)
    else if (text.startsWith('fine')) assert.equal(state === 'sent', got.includes(text), `${text}: ${state}`)
  }
})

test('a hook stops the report of a helper: a message that was just sent is not taken for it', async (t) => {
  const { page } = await begin(t)
  page.say('heldbetween us')
  await page.sees('you said heldbetween us')
  await page.rest()
  assert.equal(page.all('user')[0].state, 'sent')
})

test('sent again after the connection was lost: it is there already, also when it looks like a key', async (t) => {
  const { page } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  const id = randomUUID()
  const same = { type: 'say', conversation: page.conversation, id, text: `it is ghp_${'aB3dE6gH9k'.repeat(4)}` }
  page.tell({ ...same, sure: true })
  await until(() => page.messages.some((one) => one.type === 'said' && one.id === id))
  page.tell(same)
  await until(() => page.messages.filter((one) => one.type === 'said' && one.id === id).length === 2)
  assert.equal(page.messages.some(({ type }) => type === 'refused'), false)
})

test('the longest message arrives, whatever its signs, and one that is longer is refused with a reason', async (t) => {
  const { page } = await begin(t)
  // Six signs each on their way.
  const longest = '\u0001'.repeat(100_000)
  page.say(longest)
  await until(() => page.closed || page.all('user').some(({ state }) => state === 'sent'), 'it arrives')
  assert.equal(page.closed, false)
  assert.equal(page.texts('user')[0].length, longest.length)
  page.say(`${longest}x`)
  await until(() => page.messages.some(({ type, why }) => type === 'refused' && /too long/.test(why)), 'it says why')
  assert.equal(page.all('user').length, 1)
})

test('a question stays open when something is said, and that is read after the answer', async (t) => {
  const { home, page } = await begin(t)
  page.say('ask')
  const { id } = await page.open()
  page.say('yes')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  await new Promise((next) => setTimeout(next, 200))
  assert.equal(page.items.get(id).state, 'open')
  assert.equal(read(home, 'answers').length, 0)
  page.act('answer', { item: id, choice: 'no' })
  await until(() => page.all('user').every(({ state }) => state === 'sent'))
  assert.equal(read(home, 'answers')[0].behavior, 'deny')
})

test('asking first or auto: a new conversation is in auto, what is chosen counts at once, and an older one keeps what it has', async (t) => {
  const { home, page, laptop } = await begin(t)
  assert.equal(page.state.mode, 'auto')
  page.say('touch')
  await page.sees('touched')
  await page.rest()
  assert.equal(page.all('ask').length, 0)
  page.act('mode', { mode: 'default' })
  await until(() => page.state.mode === 'default')
  page.act('mode', { mode: 'bypassPermissions' })
  page.say('touch')
  const { id } = await page.open()
  // To auto while it asks: what was asked still waits.
  page.act('mode', { mode: 'auto' })
  await until(() => page.state.mode === 'auto')
  assert.equal(page.items.get(id).state, 'open')
  page.act('answer', { item: id, choice: 'yes' })
  await page.rest()
  page.act('mode', { mode: 'default' })
  await until(() => read(home, 'modes').length === 4)
  assert.deepEqual(read(home, 'modes'), ['auto', 'default', 'auto', 'default'])
  assert.ok(!existsSync(join(home.userHome, '.claude', 'settings.json')), 'the settings of the person stay as they are')

  // Chosen before the first message, and kept over a restart.
  const first = page.conversation
  page.tell({ type: 'open', conversation: null })
  await until(() => page.state.conversation === null)
  page.tell({ type: 'say', conversation: randomUUID(), id: randomUUID(), text: 'touch', mode: 'default' })
  await until(() => page.state.doing === 'working' && page.state.mode === 'default')
  await home.stop()
  // One from before there was a choice: as it is set in Claude itself.
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'))
  assert.deepEqual(db.prepare('SELECT mode FROM modes').all().map(({ mode }) => mode), ['default', 'default'])
  db.prepare('DELETE FROM modes WHERE conversation_id = ?').run(first!)
  db.close()
  rmSync(join(home.userHome, 'modes'))
  const later = new Browser(await start(t, { chat: true, place: home.place }))
  assert.equal((await later.signIn(laptop)).status, 200)
  const again = await ChatPage.open(later, { conversation: first })
  assert.equal(again.state.mode, '')
  again.say('hello')
  await again.rest()
  await again.sees('you said hello')
  assert.equal(again.state.mode, 'default', 'as Claude tells it')
  assert.deepEqual(read(home, 'modes'), [], 'nothing is changed in it')
})

test('quick changes of asking first or auto: one of the last counts, everywhere the same, and nothing says that Claude did it', async (t) => {
  const { home, browser, page } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  const other = await ChatPage.open(browser, { conversation: page.conversation })
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'), { readOnly: true })
  t.after(() => db.close())
  // Both pages, what the next Claude starts with, and what this Claude was last told; it began in auto.
  const all = () => [page.state.mode, other.state.mode, db.prepare('SELECT mode FROM modes').get()!.mode, read(home, 'modes').at(-1) ?? 'auto']
  const quiet = async () => {
    let [was, since] = ['', Date.now()]
    await until(() => {
      const now = JSON.stringify([all(), read(home, 'modes').length, page.messages.length, other.messages.length])
      if (now !== was) [was, since] = [now, Date.now()]
      return Date.now() - since > 300
    }, 'quiet')
  }
  for (const both of [false, true]) for (const apart of [0, 1, 5, 30]) for (const modes of [['default', 'auto'], ['auto', 'default', 'auto'], ['default', 'auto', 'default', 'auto'], ['default', 'auto', 'default']]) {
    for (const [i, mode] of modes.entries()) {
      ;(both && i % 2 ? other : page).act('mode', { mode })
      if (apart) await new Promise((next) => setTimeout(next, apart))
    }
    await quiet()
    const last = page.state.mode
    // Nothing says which of two connections arrives first, so there either of the last two may win.
    assert.ok((both ? modes.slice(-2) : modes.slice(-1)).includes(last), `${modes} at ${apart}: ${last}`)
    assert.deepEqual(all(), [last, last, last, last], `${modes} at ${apart}, over ${both ? 'two' : 'one'}`)
  }
  assert.deepEqual(page.texts('note'), [])
})

test('Claude that will not ask first gets no messages', async (t) => {
  const { home, page } = await begin(t)
  writeFileSync(join(home.userHome, 'no-default'), '')
  page.tell({ type: 'say', conversation: page.conversation = randomUUID(), id: randomUUID(), text: 'touch', mode: 'default' })
  page.say('and this')
  await until(() => page.all('user').length === 2 && page.all('user').every(({ state }) => state === 'unsent'))
  assert.deepEqual(read(home, 'said'), [])
  assert.match(page.texts('note').join(), /^Claude will not ask first here/)
})

test('auto that is not possible, or that Claude leaves by itself: it asks first, and the page says so', async (t) => {
  const { home, page } = await begin(t)
  writeFileSync(join(home.userHome, 'no-auto'), '')
  page.say('touch')
  await page.open()
  assert.equal(page.state.mode, 'default')
  assert.deepEqual(page.texts('note'), ['Auto is not possible here, so Claude asks you first. Claude says: auto mode disabled by settings'])
  page.act('stop')
  await page.rest()
  rmSync(join(home.userHome, 'no-auto'))
  page.act('mode', { mode: 'auto' })
  await until(() => page.state.mode === 'auto')
  page.say('leavesauto')
  await page.sees('no more auto')
  assert.equal(page.state.mode, 'default')
  assert.equal(page.texts('note').at(-1), 'Claude stopped with auto by itself. It asks you first now.')
  await page.rest()
  page.act('mode', { mode: 'auto' })
  await until(() => page.state.mode === 'auto')
  page.say('unchecked')
  await until(() => page.state.mode === 'default')
  await page.sees('it was held back')
  assert.match(page.texts('note').at(-1), /^Auto does not work here: .*asks you first/)
})

test('helpers: one that waits for its own command stays, one that asks has a name, and the result of one that is done shows', async (t) => {
  const { home, page } = await begin(t)
  const work = () => page.state.work.map(({ title, now, over, result }: any) => [title, now, over, result].filter(Boolean).join(' | '))
  page.say('naps')
  await page.sees('it builds')
  await page.rest()
  assert.deepEqual(work(), ['Build the shed'])
  writeFileSync(join(home.userHome, 'asleep'), '')
  await until(() => work()[0]?.includes('Waits'))
  assert.deepEqual(work(), ['Build the shed | Waits for Saw the planks'])
  assert.equal(page.groups[0].conversations[0].mark, 'busy')
  writeFileSync(join(home.userHome, 'awake'), '')
  await until(() => work()[0] === 'Build the shed')
  writeFileSync(join(home.userHome, 'built'), '')
  await until(() => page.state.work[0]?.over)
  assert.deepEqual(work(), ['Build the shed | done | The shed stands.\nIt has two windows.'])
  assert.equal(page.all('tool')[0].output, 'The shed stands.\nIt has two windows.', 'also later, in the step that began it')

  page.say('askslater')
  const ask = await page.open()
  assert.equal(ask.helper, 'Water the tulips')
})

test('stop tells what ended with it and what goes on', async (t) => {
  const { home, page } = await begin(t)
  page.say('naps')
  await page.sees('it builds')
  await page.rest()
  writeFileSync(join(home.userHome, 'asleep'), '')
  await until(() => page.state.work[0]?.now)
  page.say('work')
  await page.sees('started')
  await page.rest()
  // The stand-in tells of the whole list anew: the one that waits is still there.
  assert.equal(page.state.work.filter(({ kind }: any) => kind === 'helper').length, 2)
  page.say('long')
  await page.sees('word3 ')
  page.act('stop')
  await page.rest()
  assert.deepEqual(page.texts('note'), ['You stopped Claude here. Its 2 helpers ended too. 2 commands in the background still run.'])
  assert.deepEqual(page.state.work.filter(({ over }: any) => over).map(({ over }: any) => over), ['stopped', 'stopped'])
})

test('stop: Claude ends, a waiting message stays with the person, and the same Claude goes on', async (t) => {
  const { home, page } = await begin(t)
  page.say('long')
  await page.sees('word3 ')
  page.say('wait for it')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  page.act('stop')
  await page.rest()
  await until(() => page.all('user')[1].state === 'unsent')
  assert.deepEqual(page.texts('note'), ['You stopped Claude here.'], 'a stop is no failure')
  assert.deepEqual(read(home, 'said'), ['long'])
  page.act('again', { item: page.all('user')[1].id })
  await page.sees('you said wait for it')
  assert.equal(home.starts().length, 1)
})

test('stop when Claude does not listen: its process is ended, and the next message starts it again', async (t) => {
  const { home, page } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  page.say('hang')
  await until(() => read(home, 'said').length === 2)
  page.act('stop')
  // Said while it is still being stopped: that goes to the new one by itself.
  await until(() => page.state.doing === 'stopping')
  page.say('there?')
  await until(() => page.texts('claude').some((text) => text.includes('you said there?, after hello')), 'an answer', 15_000)
  assert.deepEqual(home.starts().map(({ args }) => args.includes('--resume')), [false, true])
})

test('what Claude thought, what it waits for and how long that took', async (t) => {
  const { page } = await begin(t)
  /** All that the page was told since then, in this order, however short it was. */
  const told = (from: number, wanted: [string, string?][]) => {
    const states = page.messages.slice(from).filter(({ type }) => type === 'state').map(({ doing, waits }) => [doing, waits.about])
    let at = -1
    for (const [doing, about] of wanted) assert.ok((at = states.findIndex((one, i) => i > at && one[0] === doing && (about === undefined || one[1] === about))) >= 0, `${doing} ${about ?? ''} in ${JSON.stringify(states)}`)
  }
  page.say('think 400')
  await page.sees('there are 17')
  await page.rest()
  told(0, [['thinking'], ['working', 'Count them'], ['idle']])
  assert.deepEqual(page.all('thought').map(({ text, took }) => [text, took]), [['I weigh **the roses**.', 12_345]], 'one without words is not kept')
  const [{ took }] = page.all('tool')
  assert.ok(took >= 200 && took < 2000, String(took))

  // The wait for a person is not the time of the step.
  page.say('ask')
  const ask = await page.open()
  await new Promise((next) => setTimeout(next, 600))
  page.act('answer', { item: ask.id, choice: 'yes' })
  await page.sees('after the answer')
  assert.ok(page.all('tool').at(-1).took < 500, String(page.all('tool').at(-1).took))

  await page.rest()
  const before = page.messages.length
  page.say('troubles')
  await until(() => page.texts('note').length === 3)
  await page.rest()
  told(before, [['retrying', 'Anthropic has too much to do, try 1 of 10'], ['retrying', 'no answer, try 2 of 10'], ['compacting', ''], ['thinking'], ['idle']])
  assert.deepEqual(page.texts('note'), ['The conversation became long, so Claude summed up what was said above and goes on with that.',
    'A safety check stopped the response above', 'Claude stopped: a hook in your settings stopped it.'])
})

test('why it ended: only a stop of the person is one, and no reason gets lost', async (t) => {
  const { page, browser } = await begin(t)
  page.say('failsfirst')
  await until(() => page.texts('note').length)
  assert.deepEqual(page.texts('note'), ['What Claude did by itself stopped: You have reached your limit'])
  page.say('fail but goes on')
  await until(() => page.texts('note').length === 2)
  assert.equal(page.texts('note')[1], 'Claude stopped: You have reached your limit')
  await page.rest()
  page.say('recovers')
  await page.sees('done after all')
  await page.rest()
  assert.equal(page.texts('note').length, 2, 'it went on, so it did not stop')
  // At work, and with a question open.
  for (const words of ['long', 'ask']) {
    const other = await ChatPage.open(browser, { conversation: null })
    other.say(words)
    await until(() => other.state?.doing === 'writing' || other.all('ask').length)
    other.act('archive')
    await until(async () => (await ChatPage.open(browser, { conversation: other.conversation })).state.conversation.archived)
    const again = await ChatPage.open(browser, { conversation: other.conversation })
    await until(() => again.state.doing === 'idle')
    assert.deepEqual(again.texts('note'), [], words)
  }
})
test('how long a step took is without the wait for the person, also of the step beside it', async (t) => {
  const { page } = await begin(t)
  page.say('pair')
  const ask = await page.open()
  await new Promise((then) => setTimeout(then, 1200))
  page.act('answer', { item: ask.id, choice: 'yes' })
  await page.sees('both done')
  const [one, two] = page.all('tool').map(({ took }) => took)
  assert.ok(one < 600, `${one}`)
  assert.ok(two >= 90 && two < 900, `${two}`)
})

test('usage: told by Claude without a turn, once a minute, and asked again after a failure', async (t) => {
  const { home, page } = await begin(t)
  const asked = async () => {
    const before = page.messages.length
    page.act('usage')
    return (await until(() => page.messages.slice(before).find(({ type }) => type === 'usage'))).usage
  }
  writeFileSync(join(home.userHome, 'no-usage'), '')
  assert.equal(await asked(), null)
  rmSync(join(home.userHome, 'no-usage'))
  const usage = await asked()
  assert.deepEqual(usage.limits.map(({ kind, percent, of, severity }: any) => [kind, percent, of, severity]), [['session', 12.4, '', 'normal'], ['weekly_all', 81, '', 'warning'], ['weekly_scoped', 0, 'Fable', 'normal']])
  assert.deepEqual(usage.extra, { used: 1234, most: 5000, currency: 'EUR' })
  assert.deepEqual(await asked(), usage)
  assert.equal(home.starts().length, 2)
})

test('a new conversation in a folder of its own: only one that is there, or made when asked', async (t) => {
  const { home, page, browser } = await begin(t)
  const sayIn = (page: ChatPage, folder: string) => page.tell({ type: 'say', conversation: page.conversation ??= randomUUID(), id: randomUUID(), text: 'hello', folder })
  const told = async (path: string, more = {}) => {
    const before = page.messages.length
    page.act('folder', { path, ...more })
    return until(() => page.messages.slice(before).find(({ type }) => type === 'folder'))
  }
  const roses = join(home.userHome, 'roses')
  assert.match((await told('roses')).why, /Type the whole path/)
  // The usual one is there as soon as it is wanted.
  assert.equal((await told('~/claude-workspace')).folder.name, '~/claude-workspace')
  assert.deepEqual(await told('~/roses'), { type: 'folder', why: 'There is no such folder.', make: '~/roses' })
  assert.ok(!existsSync(roses))
  assert.deepEqual((await told('~/roses', { make: true })).folder, { path: roses, name: '~/roses' })
  writeFileSync(join(roses, 'file'), '')
  assert.match((await told('~/roses/file')).why, /cannot be used/)
  symlinkSync(roses, join(home.userHome, 'link'))
  assert.equal((await told('~/link/')).folder.path, roses, 'where it really is')

  sayIn(page, roses)
  await page.sees('you said hello')
  assert.equal(page.state.folder, '~/roses')
  assert.equal(home.starts().at(-1).cwd, roses)
  page.act('folders')
  const { folders } = await until(() => page.messages.find(({ type }) => type === 'folders'))
  assert.deepEqual(folders.map(({ name }: any) => name), ['~/claude-workspace', '~/roses'])
  // Another one is where it always was, and one whose folder is gone does not begin somewhere else.
  const other = await ChatPage.open(browser, { conversation: null })
  other.say('hello')
  await other.sees('you said hello')
  assert.equal(other.state.folder, '~/claude-workspace')
  const third = await ChatPage.open(browser, { conversation: null })
  sayIn(third, join(home.userHome, 'gone'))
  assert.match((await until(() => third.messages.find(({ type }) => type === 'refused'))).why, /not there any more/)
})

test('permission: shown whole, answered from our own copy, and the first answer wins', async (t) => {
  const { home, page, browser } = await begin(t)
  page.say('ask')
  const ask = await page.open()
  assert.deepEqual([ask.title, ask.claudeSays], ['Run a command', 'Make a file'])
  assert.equal(ask.detail, 'touch a\\u{202e}b.txt\ntimeout: 5', 'a mark that turns text around is written out, and no field is left out')
  assert.equal(ask.rule, 'Bash: touch:*')
  const other = await ChatPage.open(browser)
  await other.open()
  page.act('answer', { item: ask.id, choice: 'maybe' })
  page.act('answer', { item: 999, choice: 'yes' })
  page.act('answer', { item: ask.id, choice: 'yes', updatedInput: { command: 'rm -rf ~' }, input: { command: 'rm' } })
  await until(() => other.all('ask')[0].state === 'yes')
  other.act('answer', { item: ask.id, choice: 'no' })
  await page.sees('after the answer')
  assert.deepEqual(read(home, 'answers'), [{ behavior: 'allow', updatedInput: { command: 'touch a\u202eb.txt', description: 'Make a file', timeout: 5 } }])
  assert.equal(other.all('ask')[0].state, 'yes')
})

test('no is no; "do not ask again" passes on only the rule, and only for this Claude', async (t) => {
  const { home, page } = await begin(t)
  page.say('ask')
  page.act('answer', { item: (await page.open()).id, choice: 'no' })
  await page.sees('after the answer')
  await page.rest()
  page.say('ask')
  page.act('answer', { item: (await page.open()).id, choice: 'always' })
  await page.rest()
  const [no, always] = read(home, 'answers')
  assert.equal(no.behavior, 'deny')
  assert.equal(always.updatedPermissions, undefined, 'that could not be taken back')
  const given = read(home, 'permissions')[0]
  assert.deepEqual(given.allow, [`Read(/${join(home.folder, 'files', home.owner.id)}/**)`, `Read(/${PAGES_FOLDER}/**)`, 'mcp__home_base__show_page', 'Bash(touch:*)'], 'beside what it may always do')
  assert.deepEqual(given.deny, [`Read(/${join(home.folder, 'handed', home.owner.id)}/**)`, `Edit(/${PAGES_FOLDER}/**)`], 'what is always closed stays closed')
  page.say('ask')
  await page.rest()
  await until(() => page.texts('claude').length === 3)
  assert.equal(page.all('ask').length, 2, 'not asked')

  const list = async (type: string, more = {}) => {
    const before = page.messages.length
    page.act(type, more)
    return (await until(() => page.messages.slice(before).find(({ type }) => type === 'allowed'))).rules
  }
  assert.deepEqual(await list('allowed'), ['Bash: touch:*'])
  assert.deepEqual(await list('take-back', { rule: 'Bash: touch' }), ['Bash: touch:*'], 'not one there')
  assert.deepEqual(await list('take-back', { rule: 'Bash: touch:*' }), [])
  page.say('ask')
  await page.open()
})

test('questions: each needs an answer, and only what was offered or typed gets through', async (t) => {
  const { home, page } = await begin(t)
  page.say('question')
  const { id } = await page.open()
  page.act('answer', { item: id, choice: 'yes', answers: [{ picked: [1] }] })
  page.act('answer', { item: id, choice: 'yes', answers: [{ picked: [7] }, { picked: [0] }] })
  page.say('typed meanwhile')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  // A key typed by accident goes nowhere, and the question stays.
  const value = randomUUID().repeat(2)
  home.secrets.save('hetzner', value, readLimits({ to: ['api.example.org'] }))
  page.act('answer', { item: id, choice: 'yes', answers: [{ picked: [1] }, { picked: [], other: `it is ${value}` }] })
  await until(() => page.messages.some(({ type, item, why }) => type === 'refused' && item === id && /keys is in this answer/.test(why)), 'it says why')
  assert.equal((await page.open()).id, id)
  assert.equal(read(home, 'answers').length, 0, 'a message is no answer')
  page.act('answer', { item: id, choice: 'yes', answers: [{ picked: [1] }, { picked: [0, 1], other: ' Kiwi ' }] })
  await page.sees('answers {"Which colour?":"Blue","Which fruit?":"Apple, Pear, Kiwi"}')
  assert.deepEqual(read(home, 'picked up'), ['typed meanwhile'])
  assert.deepEqual(page.all('ask')[0].answers, ['Blue', 'Apple, Pear, Kiwi'])
  assert.equal(page.all('tool').length, 0, 'the question is not a step as well')
})

test('stop at a question: the card goes away and cannot be answered later', async (t) => {
  const { home, page } = await begin(t)
  page.say('ask')
  const { id } = await page.open()
  // Yes, but just too late: then it was not allowed.
  page.act('stop')
  page.act('answer', { item: id, choice: 'yes' })
  await page.rest()
  assert.equal(page.all('ask')[0].state, 'gone')
  page.act('answer', { item: id, choice: 'yes' })
  assert.equal(page.all('ask')[0].state, 'gone')
  page.say('hello')
  await page.sees('you said hello')
  assert.deepEqual(read(home, 'answers'), [])
})

test('what a step did is kept in short; what happens inside a helper is not shown', async (t) => {
  const { home, page } = await begin(t)
  page.say('big')
  await page.sees('big done')
  const [step] = page.all('tool')
  assert.equal(step.state, 'done')
  assert.ok(step.detail.length < 2200 && step.output.length < 4200 && step.output.includes('left out'))
  await page.rest()
  page.say('helper')
  await page.sees('helped')
  assert.ok(!readFileSync(join(home.folder, 'chat.sqlite-wal')).includes('secret of the helper'))
})

test('a result of something in the background does not end the turn', async (t) => {
  const { page } = await begin(t)
  page.say('between them')
  await page.sees('you said between them')
  await page.rest()
  assert.ok(page.all('claude').every(({ state }) => state === 'done'))
})

test('Claude fails or falls over: it says why, and the next message goes on', async (t) => {
  const { home, page } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  page.say('fail')
  await until(() => page.texts('note').includes('Claude stopped: You have reached your limit'))
  assert.ok(!page.texts('claude').some((text) => text.includes('limit')), 'told once')
  await page.rest()
  page.say('die')
  await until(() => page.texts('note').some((text) => text.includes('out of memory')))
  page.say('and now')
  await page.sees('you said and now, after hello')
  assert.equal(home.starts().length, 2)
  // Claude's own copy is gone.
  page.say('die')
  await until(() => page.texts('note').length === 3)
  rmSync(join(home.userHome, 'kept'), { recursive: true })
  page.say('lost?')
  await until(() => page.texts('note').some((text) => text.includes('no longer has this conversation')))
  await until(() => page.all('user').at(-1).state === 'unsent')
  page.act('again', { item: page.all('user').at(-1).id })
  await page.sees('you said lost?, after nothing')
})

test('after a restart everything is there, what was going on has an end, and Claude goes on', async (t) => {
  const { home, page, laptop } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  page.say('ask')
  await page.open()
  page.say('waits')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  const begun = Date.now()
  await home.stop()
  assert.ok(Date.now() - begun < 4000)
  // As when the power goes while Claude still starts: then the disk says that it waits, and nobody will send it.
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'))
  assert.equal(db.prepare("UPDATE items SET going = 1, content = json_set(content, '$.state', 'waiting') WHERE content ->> 'text' = 'waits'").run().changes, 1)
  db.close()
  const again = await start(t, { chat: true, place: home.place })
  const later = new Browser(again)
  assert.equal((await later.signIn(laptop)).status, 200)
  const back = await ChatPage.open(later)
  assert.deepEqual(back.all('user').map(({ text, state }) => [text, state]), [['hello', 'sent'], ['ask', 'sent'], ['waits', 'unsent']])
  assert.equal(back.all('ask')[0].state, 'gone')
  assert.deepEqual(read(again, 'said'), ['hello', 'ask'], 'nothing goes by itself after a restart')
  back.say('back')
  await back.sees('you said back, after hello')
})

/** Home base stops, and starts again on the same data. */
async function startAgain(t: TestContext, home: Home, laptop: Parameters<Browser['signIn']>[0], conversation: string | null) {
  await home.stop()
  const again = await start(t, { chat: true, place: home.place })
  const browser = new Browser(again)
  await browser.signIn(laptop)
  return { home: again, page: await ChatPage.open(browser, { conversation }) }
}
const CUT = /^Home base stopped before Claude was done/
const lastFew = (home: Home) => [...read(home, 'said'), ...read(home, 'picked up')]
test('home base stops while Claude is at work: it says so once, and one press sends all of that turn once more', async (t) => {
  const { home, page, laptop } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  page.say('steps')
  await until(() => page.all('tool').length)
  page.say('and the roses')
  await page.sees('word3 ')
  assert.deepEqual(lastFew(home), ['hello', 'steps', 'and the roses'])
  let now = await startAgain(t, home, laptop, page.conversation)
  // Not pressed, it stays, and does not come twice.
  now = await startAgain(t, now.home, laptop, page.conversation)
  const [note, ...more] = now.page.all('note')
  assert.deepEqual([CUT.test(note.text), note.again.length, more.length], [true, 2, 0])
  assert.ok(now.page.groups.some(({ conversations }) => conversations.some(({ id, mark }: any) => id === page.conversation && mark === 'failed')), 'its tab shows it')
  assert.equal(lastFew(now.home).length, 3, 'nothing goes by itself')
  const other = await ChatPage.open(now.page.browser, { conversation: page.conversation })
  for (const one of [now.page, other, now.page]) one.act('again', { item: note.id })
  await until(() => lastFew(now.home).filter((text) => text === 'and the roses').length === 2, 'both go again')
  now.page.say('last')
  await until(() => other.texts('user').includes('last'))
  assert.deepEqual(other.texts('user'), ['hello', 'steps', 'and the roses', 'steps', 'and the roses', 'last'])
  assert.deepEqual([other.all('note').length, other.all('note')[0].again], [1, undefined])
})
test('home base stops: only what was not done is told as cut off', async (t) => {
  // What was said last, what to wait for, and whether something was cut off.
  const cases: [string, (page: ChatPage, home: Home) => unknown, boolean][] = [
    ['nothing written yet', (page, home) => { page.say('hang'); return until(() => read(home, 'said').includes('hang')) }, true],
    ['a question is open', (page) => { page.say('ask'); return page.open() }, true],
    ['done', async (page) => { page.say('more'); await page.sees('you said more'); await page.rest() }, false],
    ['the person pressed Stop', async (page, home) => {
      page.say('hang')
      await until(() => read(home, 'said').includes('hang'))
      page.act('stop')
      await until(() => page.state.doing === 'stopping')
    }, false],
    ...(['done', 'called', 'broken', 'error'] as const).map((how): typeof cases[number] => [`its last word is: ${how}`, (page, home) => { page.say(`ends ${how}`); return until(() => read(home, 'at work').length) }, how !== 'done']),
  ]
  await Promise.all(cases.map(async ([what, happens, cut]) => {
    const { home, page, laptop } = await begin(t)
    page.say('hello')
    await page.sees('you said hello')
    await page.rest()
    await happens(page, home)
    const now = await startAgain(t, home, laptop, page.conversation)
    assert.equal(now.page.texts('note').filter((text) => CUT.test(text)).length, cut ? 1 : 0, what)
    assert.ok(now.page.all('user').every(({ state }) => state === 'sent'), what)
  }))
})
test('home base stops while Claude does something of its own: a message it had not read is there, once and not sent', async (t) => {
  await Promise.all(['done', 'called', 'broken', 'error'].map(async (how) => {
    const { home, page, laptop } = await begin(t)
    page.say('hello')
    await page.sees('you said hello')
    await page.rest()
    page.say(`unread ${how}`)
    await until(() => read(home, 'at work').length)
    const now = await startAgain(t, home, laptop, page.conversation)
    assert.deepEqual(now.page.all('user').map(({ text, state }) => [text, state]), [['hello', 'sent'], [`unread ${how}`, 'unsent']], how)
    assert.deepEqual(now.page.texts('note'), [], `${how}: Claude did not stop by itself`)
  }))
})
test('in the archive Claude does not start: what waited there is not sent, until the person does that', async (t) => {
  const { home, page } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  page.say('hang')
  await until(() => read(home, 'said').includes('hang'))
  page.act('stop')
  await until(() => page.state.doing === 'stopping')
  page.say('after all')
  await until(() => page.texts('user').includes('after all'))
  page.act('archive')
  await until(() => page.all('user').at(-1).state === 'unsent', 'not sent', 15_000)
  assert.equal(home.starts().length, 1)
  page.act('restore')
  await until(() => !page.state.conversation.archived)
  page.act('again', { item: page.all('user').at(-1).id })
  await page.sees('you said after all')
})
test('archived while Claude starts, and restored: what is said then is answered', async (t) => {
  const { home, page } = await begin(t)
  writeFileSync(join(home.userHome, 'slow-start'), '')
  page.say('hello')
  await until(() => home.starts().length)
  page.act('archive')
  page.act('restore')
  page.say('and now')
  await until(() => page.texts('user').includes('and now'))
  rmSync(join(home.userHome, 'slow-start'))
  await page.sees('you said and now')
  await page.rest()
  assert.ok(page.all('user').every(({ state }) => state !== 'waiting'))
})

test('conversations: several at work at once, each only on the pages that show it; delete one for good', async (t) => {
  const { home, page, browser } = await begin(t)
  page.say('long secret-of-the-first')
  await page.sees('word3 ')
  const other = await ChatPage.open(browser, { conversation: null })
  assert.equal(other.items.size, 0)
  other.say('hello from two')
  await other.sees('you said hello from two, after nothing')
  assert.equal(page.state.doing, 'writing', 'the first goes on')
  // Taken back to change it: it comes back only if it was still there.
  page.say('to change')
  const item = await until(() => page.all('user').find(({ state }) => state === 'waiting'))
  page.act('cancel', { item: item.id, change: true })
  page.act('cancel', { item: item.id, change: true })
  await until(() => page.messages.some(({ type }) => type === 'back'))
  await until(() => other.groups[0]?.conversations.some(({ mark }: any) => mark === 'news'))
  assert.deepEqual(other.groups.map(({ name, conversations }) => [name, conversations.map(({ title, mark }: any) => `${title}: ${mark}`)]), [['General', ['long secret-of-the-first: busy', 'hello from two: news']]])
  page.act('stop')
  await page.rest()
  assert.deepEqual(page.messages.filter(({ type }) => type === 'back').map(({ text }) => text), ['to change'])
  assert.equal(page.texts('user').length, 1, 'a page only gets what it shows')
  other.say('ask')
  const ask = await other.open()
  // A question of one cannot be answered from another.
  page.act('answer', { item: ask.id, choice: 'yes' })
  page.act('stop')
  // Only from the archive.
  other.tell({ type: 'delete', conversation: page.conversation })
  other.tell({ type: 'archive', conversation: page.conversation })
  await until(() => page.state.conversation.archived)
  assert.equal(page.texts('user').length, 1)
  page.say('still there?')
  assert.match((await until(() => page.messages.find(({ type, why }) => type === 'refused' && /archive/.test(why)))).why, /Restore it first/)
  const first = page.conversation
  other.tell({ type: 'delete', conversation: first })
  await until(() => page.items.size === 0 && page.state.conversation === null)
  other.tell({ type: 'forget', conversation: first })
  await until(() => ['chat.sqlite', 'chat.sqlite-wal'].every((name) => !readFileSync(join(home.folder, name)).includes('secret-of-the-first')), 'nothing of it is left')
  assert.equal(other.all('ask')[0].state, 'open')
  await page.act('open', { conversation: other.conversation })
  await page.sees('you said hello from two')
  assert.equal(home.starts().length, 2)
})

test('a helper beside the conversation asks: its card stays until it is answered', async (t) => {
  const { home, page, browser } = await begin(t, { env: { HOME_BASE_AT_ONCE: '1' } })
  page.say('askslater')
  const ask = await page.open()
  await page.rest()
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  assert.equal(page.all('ask')[0].state, 'open')
  page.say('takes 200')
  await page.sees('it took')
  await page.rest()
  assert.ok(page.all('tool').at(-1).took >= 100, 'nobody waits for that helper, so the clock goes on')
  await until(() => page.groups[0].conversations[0].mark === 'asks', 'the mark')
  // It waits for the person, so it makes no room for another.
  const other = await ChatPage.open(browser, { conversation: null })
  other.say('hello')
  await until(() => other.messages.find(({ type }) => type === 'refused'), 'no room')
  page.act('answer', { item: ask.id, choice: 'yes' })
  assert.equal(await until(() => read(home, 'helper')[0], 'the helper goes on'), 'made')
  await until(() => page.all('ask')[0].state === 'yes')

  // Stop takes it back, like all it asks.
  page.say('askslater')
  await page.open()
  await page.rest()
  page.say('hang')
  await until(() => page.state.doing !== 'idle')
  page.act('stop')
  await until(() => page.all('ask').at(-1).state === 'gone', 'taken back')
})

test('what Claude planned for later keeps it running, and is told', async (t) => {
  const { home, page, browser } = await begin(t, { env: { HOME_BASE_AT_ONCE: '1' } })
  page.say('timer 1500')
  await page.sees('it is planned')
  await page.rest()
  const [timer] = page.state.work
  await until(() => page.groups[0].conversations[0].planned, 'so that archiving can ask first')
  assert.deepEqual([page.state.work.length, timer.kind, timer.title, timer.now > Date.now()], [1, 'timer', 'look at the roses', true])
  await until(() => page.groups[0].conversations[0].mark !== 'busy', 'it does nothing now')
  const other = await ChatPage.open(browser, { conversation: null })
  other.say('hello')
  await until(() => other.messages.find(({ type }) => type === 'refused'), 'it makes no room')
  await page.sees('you said by itself')
  await until(() => page.state.work.length === 0, 'it is over')
  await page.rest()
  assert.equal(home.starts().length, 1)
  other.say('hello')
  await other.sees('you said hello')
})

test('which model answers, and how hard it thinks: per conversation, only what Claude offers, and kept', async (t) => {
  const { home, page, browser, laptop } = await begin(t)
  const last = (one = home) => read(one, 'answering').at(-1)
  const models = async (from = page) => {
    from.tell({ type: 'models' })
    return (await until(() => from.messages.find(({ type }) => type === 'models'))).models
  }
  assert.deepEqual(await models(), [], 'not known before Claude ran')
  assert.equal(page.state.model.name, 'Model')
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  assert.deepEqual(last(), { model: 'claude-big-1', effort: null })
  assert.deepEqual(page.state.model, { value: 'big', effort: '', name: 'Big' }, 'what runs, though nothing was chosen')
  page.act('choose', { model: 'big', effort: 'high' })
  await until(() => page.state.model.effort === 'high')
  page.say('more')
  await page.sees('you said more')
  await page.rest()
  assert.deepEqual(last(), { model: 'claude-big-1', effort: 'high' })

  // Changed in Claude itself, by typing /model: then the button says what answers.
  page.say('/model small')
  await page.rest()
  page.say('again')
  await page.sees('you said again')
  await page.rest()
  assert.deepEqual([page.state.model.value, page.state.model.name], ['small', 'Small'])
  page.act('choose', { model: 'big', effort: 'high' })
  await until(() => page.state.model.name === 'Big')
  page.say('and again')
  await page.sees('you said and again')
  assert.equal(last().model, 'claude-big-1')

  // Not offered, and an effort that this model does not have.
  page.act('choose', { model: '--settings', effort: '' })
  page.act('choose', { model: 'small', effort: 'high' })
  await until(() => page.state.model.name === 'Small')
  assert.deepEqual(page.state.model, { value: 'small', effort: '', name: 'Small' })

  // Before the first message of a new one; the other conversation keeps its own.
  const other = await ChatPage.open(browser, { conversation: null })
  other.tell({ type: 'choose', conversation: null, model: 'small', effort: '' })
  await until(() => other.state.model.name === 'Small')
  other.say('hello')
  await other.sees('you said hello')
  await other.rest()
  assert.equal(last().model, 'claude-small-1')
  other.act('choose', { model: 'default', effort: 'default' })
  await until(() => other.state.model.value === 'default')
  assert.equal(other.state.model.name, 'Big')
  assert.equal(page.state.model.value, 'small')

  await home.stop()
  const again = await start(t, { chat: true, place: home.place })
  const later = new Browser(again)
  await later.signIn(laptop)
  const back = await ChatPage.open(later, { conversation: page.conversation })
  assert.equal(back.state.model.name, 'Small')
  assert.equal((await models(back)).length, 3, 'known before Claude runs')
  back.say('third')
  await back.sees('you said third')
  await back.rest()
  assert.equal(last(again).model, 'claude-small-1')

  // One that is not there any more.
  await again.stop()
  writeFileSync(join(home.userHome, 'without-small'), '')
  const third = await start(t, { chat: true, place: home.place })
  const now = new Browser(third)
  await now.signIn(laptop)
  const page3 = await ChatPage.open(now, { conversation: page.conversation })
  page3.say('fourth')
  await page3.sees('you said fourth')
  assert.match(page3.texts('note')[0], /no longer offers small/)
  assert.equal(last(third).model, 'claude-big-1')
})

test('search: all words, without capitals and accents, in names and what was said, and open there', async (t) => {
  const { home, page, browser } = await begin(t)
  const search = async (text: unknown, from = page) => {
    from.tell({ type: 'search', id: `s ${text}`, text })
    return (await until(() => from.messages.find(({ type, id }) => type === 'found' && id === `s ${text}`), `hits for ${text}`)).hits
  }
  const say = async (text: string) => { page.say(text); await page.sees(`you said ${text}`); await page.rest() }
  await say('Roses in ZÜRICH and 100% rain')
  assert.deepEqual((await search('zurich  rain')).map(({ item, match }: any) => [item === null ? 'name' : 'text', match]), [['name', 'ZÜRICH'], ['text', 'ZÜRICH'], ['text', 'ZÜRICH']])
  assert.equal((await search('zürich snow')).length, 0)
  assert.equal((await search('0% r')).length, 3, 'a sign is just a sign')
  for (const none of ['', '   ', null]) assert.deepEqual(await search(none), [])
  // Newest first, and not what a tool did or what is not a person's.
  page.say('tools 3')
  await page.sees('all steps done')
  await page.rest()
  assert.equal((await search('echo')).length, 0)
  const [first] = (await search('zurich')).filter(({ item }: any) => item !== null).slice(-1)

  // Far back: what lies between comes along, so nothing is missing.
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'))
  const put = db.prepare("INSERT INTO items (conversation_id, key, place, seq, going, content) VALUES (?, ?, ?, ?, 0, ?)")
  for (let i = 0; i < 400; i++) put.run(page.conversation, `k${i}`, 1000 + i, 1000 + i, JSON.stringify({ kind: 'claude', text: `filler ${i}`, state: 'done' }))
  db.close()
  const far = await ChatPage.open(browser, { conversation: page.conversation, at: first.item })
  assert.ok(far.items.has(first.item))
  assert.equal(far.all('claude').filter(({ text }) => text.startsWith('filler')).length, 400)
  const near = await ChatPage.open(browser, { conversation: page.conversation })
  assert.equal(near.items.size, 150)
  assert.equal(near.messages.find(({ type }) => type === 'items').more, true)
  assert.equal((await search('filler')).length, 50, 'not without end')

  // Also in the archive, and gone with the conversation.
  page.act('archive')
  assert.equal((await search('Zürich')).at(-1).archived, true)
  page.act('delete')
  await until(() => page.conversation === null)
  assert.deepEqual(await search('zurich rain '), [])
})

test('tabs in another order', async (t) => {
  const { page } = await begin(t)
  const ids: string[] = []
  for (const name of ['a', 'b', 'c']) {
    page.tell({ type: 'open', conversation: null })
    await until(() => page.conversation === null)
    page.say(name)
    ids.push(page.conversation!)
    await page.sees(`you said ${name}`)
    await page.rest()
  }
  const order = () => page.groups[0].conversations.map(({ title }: any) => title).join('')
  assert.equal(order(), 'abc')
  page.tell({ type: 'place', conversation: ids[2], before: ids[0] })
  await until(() => order() === 'cab')
  page.tell({ type: 'place', conversation: ids[2] })
  await until(() => order() === 'abc')
  page.tell({ type: 'place', conversation: ids[0], before: ids[2] })
  await until(() => order() === 'bac')
})

test('as many at once as there is room for: one at rest makes place, and goes on later', async (t) => {
  const { home, page, browser } = await begin(t, { env: { HOME_BASE_AT_ONCE: '2' } })
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  const [two, three] = [await ChatPage.open(browser, { conversation: null }), await ChatPage.open(browser, { conversation: null })]
  two.say('ask')
  await two.open()
  // The first is at rest, so it makes room.
  three.say('ask')
  await three.open()
  const refused = page.say('more')
  assert.match((await until(() => page.messages.find(({ type, id }) => type === 'refused' && id === refused))).why, /at work in 2 other conversations.*“ask”/)
  two.act('answer', { item: two.all('ask')[0].id, choice: 'no' })
  await two.rest()
  page.say('more')
  await page.sees('you said more, after hello')
  assert.deepEqual(home.starts().map(({ args }) => args.includes('--resume')), [false, false, false, true])
  assert.equal(page.all('note').length, 0)
  assert.equal(three.all('ask')[0].state, 'open')
  // Said while it is being ended to make room.
  await page.rest()
  writeFileSync(join(home.userHome, 'slow-end'), '')
  const made = two.say('hello')
  await until(() => two.messages.some(({ type, id }) => type === 'said' && id === made))
  page.say('just now')
  await page.sees('you said just now, after more')
  await two.sees('you said hello')
})

test('deleting while Claude does not listen: what waits never goes, and home base goes on', async (t) => {
  const { home, page, browser } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  page.say('hang')
  await until(() => read(home, 'said').length === 2)
  page.say('remove the old backups')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  const id = page.conversation!
  page.act('archive')
  page.act('delete')
  const refused = page.say('one more')
  assert.match((await until(() => page.messages.find((message) => message.type === 'refused' && message.id === refused))).why, /being deleted/)
  await until(() => page.state.conversation === null, 'deleted', 15_000)
  const other = await ChatPage.open(browser, { conversation: null })
  other.say('hello')
  await other.sees('you said hello, after nothing')
  assert.deepEqual(read(home, 'said'), ['hello', 'hang', 'hello'])
  assert.notEqual(other.conversation, id)
  assert.equal(home.starts().length, 2)
})

test('a report of a helper with a key in it: Claude is told to ask again twice, and the third time the person is', async (t) => {
  const { home, page } = await begin(t)
  const key = 'Zq8vR2mK5tW9xB4nC7dF'
  home.secrets.save('roses', key, readLimits({ runs: true, variable: 'ROSES' }))
  writeFileSync(join(home.userHome, 'report'), `The roses open with ${key}.`)
  const told = () => read(home, 'said').filter((text) => text.startsWith('The report of the helper')).length
  // While Claude is at work, at rest, and at work again.
  for (const [times, notes, how] of [[1, 0, ''], [2, 0, ' later'], [2, 1, '']] as const) {
    const before = read(home, 'said').length
    page.say(`reports report${how}`)
    await until(() => told() === times && page.texts('note').length === notes && read(home, 'said').length > before, `told ${times} times`)
    await page.rest()
  }
  assert.equal(told(), 2, 'or the two go round for ever')
  assert.match(page.texts('note')[0]!, /“Look for roses”.*You can read the report/)
  assert.ok(!JSON.stringify(page.messages).includes(key))
})

test('deleted stays deleted: a message that was under way is refused and brings nothing back, also after a restart', async (t) => {
  const { home, browser, laptop } = await setUpHome(t, { chat: true })
  const [page, other] = [await ChatPage.open(browser), await ChatPage.open(browser, { conversation: null })]
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  const id = page.conversation!
  page.act('archive')
  const forGood = await page.delete()
  const deleted = (one: ChatPage) => one.messages.filter(({ type }) => type === 'deleted').map(({ conversation }) => conversation)
  const isRefused = async (one: ChatPage) => {
    const said = one.say('late', randomUUID(), id)
    assert.match((await until(() => one.messages.find((message) => message.type === 'refused' && message.id === said))).why, /deleted elsewhere/)
    assert.ok(!one.groups.some(({ conversations }) => conversations.some((each: any) => each.id === id)))
  }
  await isRefused(other)
  forGood()
  await until(() => deleted(other).length, 'a page that does not show it hears it too')
  await isRefused(other)
  await home.stop()
  const later = new Browser(await start(t, { place: home.place, chat: true }))
  await later.signIn(laptop)
  const back = await ChatPage.open(later, { conversation: null, again: true, typed: [id, 'made-up'] })
  assert.deepEqual(deleted(back), [id])
  await isRefused(back)
  assert.deepEqual(read(home, 'said'), ['hello'])
})

test('a page that asks again by itself does not keep the session, and a person who goes there does', async (t) => {
  for (const again of [true, false]) for (const type of ['open', 'say']) {
    const { home, page, browser } = await begin(t)
    home.clock.ahead += SESSION_IDLE - 60_000
    page.messages = []
    page.tell({ type, again, conversation: type === 'open' ? null : randomUUID(), id: randomUUID(), text: 'hello' })
    await until(() => page.messages.some((message) => message.type === (type === 'open' ? 'items' : 'said')))
    home.clock.ahead += 61_000
    assert.equal((await browser.get('/api/me')).status, again ? 401 : 200)
  }
})

test('the machine goes off before Claude said that it has a message: it is in doubt, and the tab shows that', async (t) => {
  const { home, browser, laptop } = await setUpHome(t, { chat: true })
  const page = await ChatPage.open(browser)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  // Claude stands still, so it cannot say so.
  const { pid } = home.starts().at(-1)
  process.kill(pid, 'SIGSTOP')
  t.after(() => { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } })
  page.say('in doubt')
  await until(() => page.all('user').at(-1)?.given)
  // What is on the disk at that moment.
  const place = tempFolder(t)
  const key = join(home.folder, 'handed.key')
  chmodSync(key, 0o600)
  mkdirSync(join(place, 'data'), { mode: 0o700 })
  for (const each of readdirSync(home.folder, { withFileTypes: true })) if (each.isFile()) copyFileSync(join(home.folder, each.name), join(place, 'data', each.name))
  for (const each of [key, join(place, 'data/handed.key')]) chmodSync(each, 0)
  const later = new Browser(await start(t, { place, chat: true }))
  await later.signIn(laptop)
  const other = await ChatPage.open(later, { conversation: null })
  await until(() => other.groups[0]?.conversations.some(({ id, mark }: any) => id === page.conversation && mark === 'failed'), 'the tab shows it')
  const { state, unsure } = (await ChatPage.open(later, { conversation: page.conversation })).all('user').at(-1)
  assert.deepEqual({ state, unsure }, { state: 'unsent', unsure: true })
  process.kill(pid, 'SIGKILL')
})

test('what runs beside the conversation: what Claude says runs, and nothing longer', async (t) => {
  const { home, page, browser } = await begin(t, { env: { HOME_BASE_AT_ONCE: '1' } })
  const work = () => page.state.work.filter(({ over }: any) => !over).map(({ id, title, now }: any) => [id, title, now].filter(Boolean).join(': '))
  page.say('work')
  await page.rest()
  await until(() => work().length === 2 && work()[0].includes('garden'))
  assert.deepEqual(work(), ['a1: Look for roses: Reading garden.txt', 'b1: Start the server'], 'not what the helper itself started, or what nobody asked for')
  assert.ok(page.state.work[0].lasts > 60_000)
  assert.equal(page.groups[0].conversations[0].mark, 'busy')
  // It is not at rest, so it does not make room for another.
  const other = await ChatPage.open(browser, { conversation: null })
  other.say('hello')
  await until(() => other.messages.some(({ type }) => type === 'refused'))
  page.act('end-work', { work: 'b1' })
  await until(() => work().length === 1)
  page.say('long')
  await page.sees('word3 ')
  page.act('stop')
  await page.rest()
  assert.deepEqual(work(), ['b2: inside the helper'], 'the helper has ended, its command goes on')
  page.act('end-work', { work: 'b2' })
  await until(() => !work().length)

  // One that Claude waits for.
  page.say('waits')
  await until(() => work()[0] === 'f1: Count the tulips')
  writeFileSync(join(home.userHome, 'counted'), '')
  await page.sees('counted')
  await until(() => !work().length)
  page.say('work')
  await until(() => work().length === 2)
  await page.rest()
  page.say('die')
  await until(() => page.texts('note').length === 1)
  await until(() => !work().length, 'nothing outlives the process')
})

test('groups and marks: kept over a restart, and those from before get one', async (t) => {
  const { home, page, laptop } = await begin(t)
  page.say('fail')
  await until(() => page.groups[0]?.conversations[0]?.mark === 'failed')
  page.tell({ type: 'new-group', name: '  My   garden ' })
  await until(() => page.state.group.name === 'My garden')
  page.conversation = null
  page.say('hello')
  await page.sees('you said hello')
  const garden = page.state.group.id
  await until(() => page.groups[1].conversations[0].mark === 'news')
  page.act('read')
  await until(() => page.groups[1].conversations[0].mark === '')
  page.act('rename', { name: 'Roses' })
  page.tell({ type: 'remove-group', group: garden })
  await until(() => page.messages.find(({ type, why }) => type === 'refused' && /still conversations/.test(why)))
  await until(() => page.groups[1].conversations[0].title === 'Roses')
  await home.stop()
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'))
  // As the version before this one leaves it.
  db.exec("INSERT INTO conversations SELECT '00000000-0000-4000-8000-000000000001', person_id, 'older', folder, NULL, 1 FROM conversations LIMIT 1")
  db.close()
  const again = await start(t, { chat: true, place: home.place })
  const later = new Browser(again)
  await later.signIn(laptop)
  const back = await ChatPage.open(later)
  assert.equal(back.state.group.name, 'My garden')
  assert.deepEqual(back.groups.map(({ name, conversations }) => [name, conversations.map(({ title, mark }: any) => `${title}: ${mark}`)]), [['General', ['fail: failed', 'older: ']], ['My garden', ['Roses: ']]])
  back.act('move', { group: back.groups[0].id })
  back.tell({ type: 'remove-group', group: garden })
  await until(() => back.groups.length === 1 && back.groups[0].conversations.length === 3)
})

test('a fault in one conversation does not end home base', async (t) => {
  const { home, page, browser } = await begin(t)
  t.mock.method(console, 'error', () => {})
  page.say('long')
  await page.sees('word3 ')
  // As with a broken disk: nothing can be kept or looked up any more.
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'))
  db.exec('ALTER TABLE items RENAME TO away')
  // Longer than text waits to be saved, and than the check of who is still signed in.
  await new Promise((done) => setTimeout(done, 1500))
  page.say('waits')
  page.act('stop')
  page.act('archive')
  page.act('delete')
  await new Promise((done) => setTimeout(done, 1000))
  assert.equal((await browser.get('/')).status, 200)
  db.exec('ALTER TABLE away RENAME TO items')
  db.close()
  const back = await ChatPage.open(browser, { conversation: null })
  back.say('hello')
  await back.sees('you said hello')
})

test('a device that is signed out sends nothing any more, also not what waits', async (t) => {
  const { home, page, laptop } = await begin(t)
  const phone = new Browser(home)
  assert.equal((await phone.signIn(laptop)).status, 200)
  page.say('long')
  await page.sees('word3 ')
  const remote = await ChatPage.open(phone, { conversation: page.conversation })
  remote.say('from the lost phone')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  await phone.post('/api/logout')
  await until(() => remote.closed)
  await until(() => page.all('user')[1].state === 'unsent')
  page.act('stop')
  await page.rest()
  assert.deepEqual(read(home, 'said'), ['long'])
  assert.equal((await new Browser(home).post('/api/sections/chat/ticket')).status, 401)
})

test('never the terminal and the chat in one conversation', async (t) => {
  const { home, page, browser } = await begin(t)
  page.say('hello')
  await page.sees('you said hello')
  await page.rest()
  const [id] = readdirSync(join(home.userHome, 'kept'))
  // As if it was the last one in the terminal.
  writeFileSync(join(home.folder, `conversation-${home.owner.id}.json`), JSON.stringify({ session_id: id, transcript_path: join(home.userHome, 'kept', id!) }))
  const terminal = await LivePage.open(browser)
  await terminal.start({ goOn: true })
  const refused = page.say('both?')
  assert.match((await until(() => page.messages.find((message) => message.type === 'refused' && message.id === refused))).why, /open in the terminal/)
  terminal.tell({ type: 'stop', run: 1 })
  await terminal.status('ended')
  page.say('alone')
  await page.sees('you said alone, after hello')
})

test('not signed in to Claude: the message stays, and the page is told', async (t) => {
  const { home, page } = await begin(t)
  writeFileSync(join(home.userHome, 'signed-out'), '')
  page.tell({ type: 'look' })
  await until(() => page.state.signedIn === false)
  page.say('hello')
  await until(() => page.all('user')[0]?.state === 'unsent')
  assert.equal(home.starts().length, 0)
})

test('off until chosen: then it does not exist', async (t) => {
  const { browser } = await setUpHome(t)
  assert.equal((await browser.get(await frameOf(browser, 'chat'))).status, 404)
  assert.equal((await browser.post('/api/sections/chat/ticket')).status, 404)
})
})
