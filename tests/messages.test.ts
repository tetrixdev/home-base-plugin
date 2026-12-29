/** Messages while Claude is busy: they wait, are sent once, and answer nothing. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test, type TestContext } from 'node:test'
import { Messages } from '../src/messages.ts'
import { Status } from '../src/status.ts'
import { Browser, LivePage, setUpHome, SoftPasskey, until } from './helpers.ts'

async function begin(t: TestContext, ...flags: string[]) {
  const { home, browser } = await setUpHome(t)
  for (const flag of flags) writeFileSync(join(home.userHome, flag), '')
  const page = await LivePage.open(browser)
  await page.start()
  const lines = (name: string) => () => existsSync(join(home.userHome, name)) ? readFileSync(join(home.userHome, name), 'utf8').trim().split('\n') : []
  return { home, browser, page, said: lines('said'), answers: lines('answers') }
}
const waiting = (page: LivePage) => (page.messages.findLast(({ type }) => type === 'waiting')?.messages ?? []) as { id: number; text: string; why: string; sending: boolean }[]
const waitingIn = (messages: Messages) => {
  let list: { id: number; text: string; why: string; sending: boolean }[] = []
  messages.tell({ send: (message) => { list = message.messages as typeof list } })
  return list
}
const got = (page: LivePage, type: string) => page.messages.filter((message) => message.type === type)

describe('messages while Claude is busy', { concurrency: 8 }, () => {
test('one waits until Claude is done, and nothing is cut off', async (t) => {
  const { page, said, browser } = await begin(t)
  const other = await LivePage.open(browser)
  page.say('work1500')
  await page.sees('word3')
  page.say('after that')
  await until(() => waiting(other).length === 1)
  other.say('and then this')
  await until(() => waiting(other).length === 2)
  await until(() => waiting(page).length === 2)
  assert.deepEqual(waiting(page).map(({ text, why }) => [text, why]), [['after that', 'busy'], ['and then this', 'busy']])
  assert.equal(got(page, 'said').length, 2, 'home base has it, so the box can be empty')
  const late = await LivePage.open(browser)
  await until(() => waiting(late).length === 2)
  await page.sees('you said "and then this"', 8000)
  assert.deepEqual(said(), ['work1500', 'after that', 'and then this'])
  assert.ok(page.output.includes('finished') && !page.output.includes('CUT'))
  await until(() => waiting(page).length === 0)
})

test('Claude first goes on with what was typed in its own box', async (t) => {
  const { page, said } = await begin(t)
  page.say('work800')
  await page.sees('word2')
  page.input('work801')
  await wait(100)
  page.input('\r')
  page.say('last')
  await page.sees('you said "last"', 8000)
  assert.deepEqual(said(), ['work800', 'work801', 'last'])
  assert.ok(!page.output.includes('CUT'))
})

test('send now interrupts, and only once from two devices', async (t) => {
  const { page, said, browser } = await begin(t)
  const other = await LivePage.open(browser)
  page.say('work9000')
  await page.sees('word3')
  page.say('now please')
  await until(() => waiting(other).length === 1)
  const { id } = waiting(other)[0]!
  for (const each of [page, other, page]) each.tell({ type: 'now', run: 1, id })
  other.tell({ type: 'change', run: 1, id })
  other.tell({ type: 'cancel', run: 1, id })
  await page.sees('CUT')
  await until(() => waiting(page).length === 0)
  await wait(1000)
  assert.deepEqual(said(), ['work9000', 'now please'])
  assert.equal(got(other, 'changing').at(-1).text, null, 'too late to change it')
})

test('change and cancel: gone from the list, the text to one device only, and never sent', async (t) => {
  const { page, said, browser } = await begin(t)
  const other = await LivePage.open(browser)
  page.say('work1500')
  await page.sees('word3')
  page.say('change me')
  page.say('cancel me')
  await until(() => waiting(other).length === 2)
  const [one, two] = waiting(other)
  other.tell({ type: 'change', run: 1, id: one!.id })
  page.tell({ type: 'change', run: 1, id: one!.id })
  page.tell({ type: 'cancel', run: 1, id: two!.id })
  await until(() => got(page, 'changing').length && got(other, 'changing').length)
  assert.deepEqual([...got(page, 'changing'), ...got(other, 'changing')].map(({ text }) => text).sort(), ['change me', null])
  await page.sees('finished')
  await wait(1200)
  assert.deepEqual(said(), ['work1500'])
})

test('a question in the middle of the work: the message stays off it, also with send now', async (t) => {
  const { page, said, answers } = await begin(t)
  page.say('work999')
  await page.sees('permission?')
  page.say('meanwhile')
  await until(() => waiting(page).length === 1)
  page.tell({ type: 'now', run: 1, id: waiting(page)[0]!.id })
  await wait(1500)
  assert.deepEqual([answers(), said()], [[], ['work999']])
  assert.deepEqual(waiting(page).map(({ why, sending }) => [why, sending]), [['busy', false]])
  assert.equal(got(page, 'waiting').at(-1).asks, true)
  page.input('\r')
  await page.sees('you said "meanwhile"', 8000)
  assert.deepEqual(answers(), ['permission'])
  assert.ok(!page.output.includes('CUT'))
})

test('stopped by a person or by an error: it does not go by itself', async (t) => {
  const { page, said } = await begin(t)
  page.say('work9000')
  await page.sees('word3')
  page.say('later')
  await until(() => waiting(page).length === 1)
  page.input('\x1b')
  await until(() => waiting(page)[0]?.why === 'interrupted')
  // Another one goes straight on, and does not take this one along.
  page.say('new')
  await page.sees('you said "new"')
  await wait(1000)
  assert.deepEqual(said(), ['work9000', 'new'])
  page.tell({ type: 'now', run: 1, id: waiting(page)[0]!.id })
  await page.sees('you said "later"')

  page.say('failing')
  await page.sees('word1')
  page.say('after the error')
  await until(() => waiting(page)[0]?.why === 'error', 'it waits', 8000)
  await wait(800)
  assert.equal(said().at(-1), 'failing')
})

test('text that somebody typed in Claude’s own box is not sent along', async (t) => {
  const { page, said } = await begin(t)
  page.say('work800')
  await page.sees('word2')
  page.say('mine')
  await until(() => waiting(page).length === 1)
  page.input('half a sen')
  await until(() => waiting(page)[0]?.why === 'draft', 'it stays', 8000)
  assert.deepEqual(said(), ['work800'])
})

test('something in the background does not hold messages up', async (t) => {
  const { page } = await begin(t)
  page.say('background')
  await until(() => got(page, 'said').length === 1)
  page.say('go on')
  await page.sees('you said "go on"')
})

/** What becomes of messages when their device is ... */
for (const how of ['removed', 'signed out', 'reset', 'removed, page closed', 'removed, another page open', 'only closed'])
  test(`device ${how}: ${how === 'only closed' ? 'its messages still go' : 'its messages come back unsent, in order'}`, async (t) => {
    const { home, browser, laptop } = await setUpHome(t)
    const phoneKey = new SoftPasskey()
    await browser.addDevice(laptop, phoneKey)
    const phone = new Browser(home)
    await phone.signIn(phoneKey)
    const page = await LivePage.open(phone)
    await page.start()
    const other = how === 'removed, another page open' ? await LivePage.open(browser) : null
    page.say('work1500')
    await page.sees('word3')
    const written = ['one', 'two', 'three']
    for (const text of written) page.say(text)
    await until(() => waiting(page).length === 3)
    if (how.includes('closed')) {
      page.socket.close()
      await until(() => page.closed !== null)
    }
    if (how.startsWith('removed')) {
      const { id } = (await browser.devices()).find(({ name }) => name === 'Phone')!
      assert.equal((await browser.removeDevice(id, laptop)).status, 200)
    }
    if (how === 'signed out') await phone.post('/api/logout')
    // In another process, so only noticed by looking.
    if (how === 'reset') home.store.endAllSessions()
    await wait(4500)
    const said = readFileSync(join(home.userHome, 'said'), 'utf8').trim().split('\n')
    const stays = how === 'only closed'
    assert.deepEqual(said, stays ? ['work1500', ...written] : ['work1500'])
    assert.equal(got(page, 'back').length, 0, 'not to the device that is out')

    const again = new Browser(home)
    await again.signIn(laptop)
    const next = other ?? await LivePage.open(again)
    await wait(200)
    assert.deepEqual(got(next, 'back').map(({ text, why }) => [text, why]), stays ? [] : written.map((text) => [text, 'signed out']))
    assert.deepEqual(waiting(next), [])
    assert.equal(got(await LivePage.open(again), 'back').length, 0, 'once')
    await wait(1000)
    assert.equal(readFileSync(join(home.userHome, 'said'), 'utf8').trim().split('\n').length, said.length)
  })

test('a message does not outlive the run: it goes back, once', async (t) => {
  const { page, home, browser } = await begin(t)
  const other = await LivePage.open(browser)
  page.say('work9000')
  await page.sees('word3')
  page.say('not for the next')
  await until(() => waiting(other).length === 1)
  page.tell({ type: 'again', run: 1 })
  await until(() => page.state.run === 2 && home.starts().length === 2)
  await wait(1500)
  assert.deepEqual([got(page, 'back').map(({ text }) => text), got(other, 'back')], [['not for the next'], []])
  assert.deepEqual(waiting(page), [])
  assert.ok(!page.output.includes('not for the next'))

  // Nobody looks when it ends: for who comes next.
  page.say('work9000')
  await page.sees('word3')
  page.say('keep this')
  await until(() => waiting(page).length === 1)
  page.socket.close()
  other.socket.close()
  await until(() => page.closed && other.closed)
  process.kill(home.starts()[1].pid, 'SIGKILL')
  await wait(500)
  const next = await LivePage.open(browser)
  await until(() => got(next, 'back').length === 1)
  assert.equal(got(next, 'back')[0].text, 'keep this')
  assert.equal(got(await LivePage.open(browser), 'back').length, 0)
})

test('sent is only said when that is certain', async (t) => {
  const { page, said } = await begin(t, 'rebound')
  page.say('where am I')
  await page.sees('put away')
  await until(() => got(page, 'unsure').length === 1)
  assert.deepEqual([got(page, 'said'), said()], [[], []])
})

test('a Claude that does not say what it does: nothing is sent unless a person insists', async (t) => {
  const { page, said } = await begin(t, 'silent')
  page.say('hello')
  await until(() => got(page, 'held').length === 1)
  assert.equal(got(page, 'held')[0].unknown, true)
  assert.deepEqual(said(), [])
  page.tell({ type: 'say', run: 1, data: 'hello', id: 2, anyway: true })
  await page.sees('you said "hello"')
  await until(() => got(page, 'unsure').length === 1)
  assert.equal(got(page, 'said').length, 0)
})

test('what the protocol says', () => {
  const all = (...reports: string[]) => { const status = new Status(); return reports.map((report) => status.report(report)) }
  assert.deepEqual(all('state=idle:app=x', 'state=working', 'state=blocked:kind=permission:msg=YQ==', 'state=done', 'state=error', 'state=clear'),
    ['idle', 'working', 'blocked', 'done', 'error', 'unknown'])
  assert.deepEqual(all('state=new', 'app=x', '', 'nonsense', `state=idle:msg=${'x'.repeat(5000)}`), [null, null, null, null, null])
  // Only with something in the background does a message on it mean that Claude itself is done.
  assert.deepEqual(all('state=working:msg=YQ==', 'state=working:id=a', 'state=working', 'state=working:msg=YQ==', 'state=clear:id=a', 'state=working:msg=YQ=='),
    ['working', null, 'working', 'done', null, 'working'])
})
})

/** Without a program: what is written, and a screen the test decides. */
function alone(before: () => string) {
  const written: string[] = []
  const told: any[] = []
  const messages = new Messages({
    write: (data) => { written.push(data) },
    screen: { bracketedPaste: true, beforeCursor: async () => before() } as any,
    goesOn: () => true, everyone: () => {}, back: () => {},
  })
  const from = { send: (message: any) => { told.push(message) }, allowed: () => true }
  messages.status('idle')
  return { messages, from, told, written, sent: () => written.filter((data) => data === '\x18\x13').length }
}

test('looked at just before sending: a waiting message stays when Claude has begun something else', async () => {
  let box = ''
  let held = false
  const one = alone(() => (held ? '> not yet' : `> ${box}`))
  await wait(500)
  one.messages.status('working')
  one.messages.say(one.from, 'first', 1, false)
  one.messages.say(one.from, 'second', 2, false)
  await until(() => one.told.length === 2)
  // Somebody sends the second one now. While it is on its way Claude gets done, so the first wants to go too.
  held = true
  const second = one.told.length && waitingIn(one.messages)[1]!.id
  one.messages.now(second)
  await until(() => one.written.length === 1)
  one.messages.status('done')
  await wait(500)
  assert.deepEqual(waitingIn(one.messages).map(({ sending }) => sending), [true, true], 'both on their way, one behind the other')
  box = 'second'
  held = false
  await until(() => one.sent() === 1)
  box = ''
  one.messages.status('working')
  await wait(1000)
  assert.equal(one.written.length, 2, 'nothing of the first')
  assert.deepEqual(waitingIn(one.messages).map(({ text, why, sending }) => [text, why, sending]), [['first', 'busy', false]])
})

test('a text that does not turn up in Claude’s box is not sent', async () => {
  const one = alone(() => '> ')
  await wait(500)
  one.messages.say(one.from, 'hello', 1, false)
  await until(() => one.told.length === 1)
  assert.deepEqual([one.told[0].type, one.written.length, one.sent()], ['held', 1, 0])
})

