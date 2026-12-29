/** A computer that is signed in by a phone: who can allow it, once, for how long, and how it ends. */
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { browserName, PHONE_REQUEST_TTL, PhoneRequests } from '../src/phone-requests.ts'
import { Browser, LivePage, SoftPasskey, setUpHome, start, until, type Home, type Lies } from './helpers.ts'

const ORIGIN = 'https://home.example.org'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'

interface Asked { request: string; secret: string; number: number; link: string }

/** The owner's passkey is on the phone; `computer` has nothing. */
async function begin(t: TestContext, log?: (line: string) => void) {
  const { home, browser: phone, laptop: passkey } = await setUpHome(t, { origin: ORIGIN, ...(log && { log }) })
  return { home, phone, passkey, computer: new Browser(home) }
}
const ask = async (computer: Browser, ip = '198.51.100.7'): Promise<Asked> =>
  (await computer.post('/api/phone/start', {}, { 'User-Agent': WINDOWS, 'X-Real-IP': ip })).body
const collect = (computer: Browser, { request, secret }: Asked, extra = {}) => computer.post('/api/phone/collect', { request, secret }, extra)
async function allow(phone: Browser, passkey: SoftPasskey, { request, number }: Pick<Asked, 'request' | 'number'>, more: object = {}, lies: Lies = {}) {
  const options = await phone.post('/api/phone/options', { request, number })
  if (options.status !== 200) return options
  return phone.post('/api/phone/allow', { request, number, passkey: passkey.use(options.body, ORIGIN, lies), ...more })
}
const sessions = (home: Home) => (home.store.db.prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n

/** What the computer sends to have a change done, with the phone's answer in place of a passkey's. */
const PATHS = { add: '/api/devices/add/options', link: '/api/devices/link', remove: '/api/devices/remove' } as const
type Change = keyof typeof PATHS
const want = async (computer: Browser, change: Change, id?: string): Promise<Asked> =>
  (await computer.post('/api/devices/phone', { change, id }, { 'User-Agent': WINDOWS })).body
const change = (computer: Browser, change: Change, { request, secret }: Pick<Asked, 'request' | 'secret'>, id?: string) => computer.post(PATHS[change], { id, confirmation: { request, secret } })
/** With a computer that the phone let in, and a second device. */
async function letIn(t: TestContext, log?: (line: string) => void) {
  const all = await begin(t, log)
  const spare = new SoftPasskey()
  await all.phone.addDevice(all.passkey, spare, 'Spare')
  const asked = await ask(all.computer)
  await allow(all.phone, all.passkey, asked)
  await collect(all.computer, asked)
  const { id } = (await all.phone.devices()).find(({ name }) => name === 'Spare')!
  return { ...all, spare, spareId: id }
}

describe('a change confirmed on the phone', { concurrency: 8 }, () => {
test('adding here, a link and removing: waits, is done once, and the phone says what for', async (t) => {
  const lines: string[] = []
  const { home, phone, passkey, computer, spareId } = await letIn(t, (line) => lines.push(line))
  const look = async ({ request }: Asked) => (await phone.post('/api/phone/look', { request })).body
  const add = await want(computer, 'add')
  assert.deepEqual([(await look(add)).change, (await look(add)).browser], ['add', 'Edge on Windows'])
  assert.deepEqual((await change(computer, 'add', add)).body, { waiting: true })
  assert.equal((await allow(phone, passkey, add)).status, 200)
  const options = await change(computer, 'add', add)
  assert.equal((await change(computer, 'add', add)).status, 410, 'once')
  const own = new SoftPasskey()
  assert.equal((await computer.post('/api/devices/add', { name: 'Desk', passkey: own.create(options.body, ORIGIN) })).status, 200)
  assert.equal((await new Browser(home).signIn(own)).status, 200)

  const link = await want(computer, 'link')
  assert.equal((await look(link)).change, 'link')
  assert.deepEqual((await change(computer, 'link', link)).body, { waiting: true })
  await allow(phone, passkey, link)
  assert.match((await change(computer, 'link', link)).body.link, /#add=/)
  assert.equal(lines.filter((line) => line.endsWith(' made a link for another device')).length, 1)

  const remove = await want(computer, 'remove', spareId)
  assert.deepEqual([(await look(remove)).change, (await look(remove)).device.name], ['remove', 'Spare'])
  assert.ok(Math.abs((await look(remove)).device.createdAt - Date.now()) < 10_000, 'which one, when two have the same name')
  assert.deepEqual((await change(computer, 'remove', remove, spareId)).body, { waiting: true })
  assert.equal((await phone.devices()).length, 3)
  await allow(phone, passkey, remove)
  assert.equal((await change(computer, 'remove', remove, spareId)).status, 200)
  assert.deepEqual((await phone.devices()).map(({ name }) => name), ['Laptop', 'Desk'])
  assert.equal(lines.filter((line) => line.endsWith(' removed a device')).length, 1, 'not for each time it looks')
  assert.equal(lines.filter((line) => line.endsWith(' confirmed a change with a phone')).length, 3)
})

test('a yes is only for that change, that device and that session', async (t) => {
  const { home, phone, passkey, computer, spareId } = await letIn(t)
  const laptopId = (await phone.devices()).find(({ name }) => name === 'Laptop')!.id
  const yes = async (what: Change | 'login', id?: string) => {
    const asked = what === 'login' ? await ask(computer) : await want(computer, what, id)
    assert.equal((await allow(phone, passkey, asked)).status, 200)
    return asked
  }
  const other = new Browser(home)
  await other.signIn(passkey)
  const [login, add, link, remove] = [await yes('login'), await yes('add'), await yes('link'), await yes('remove', spareId)]
  const tries: [string, Asked, Change | 'login', string?][] = [
    ['login', login, 'login'], ['add', add, 'add'], ['link', link, 'link'], ['remove', remove, 'remove', spareId]]
  for (const [name, asked, right] of tries) {
    for (const what of ['add', 'link', 'remove'] as const) if (what !== right) assert.equal((await change(computer, what, asked, spareId)).status, 410, `${name} as ${what}`)
    if (right !== 'login') {
      assert.equal((await collect(new Browser(home), asked)).status, 410, `${name} gives no session`)
      assert.equal((await change(other, right, asked, spareId)).status, 410, `${name} in another session of the same person`)
      assert.equal((await change(computer, right, { ...asked, secret: login.secret }, spareId)).status, 410, 'without its secret')
    }
  }
  assert.equal((await change(computer, 'remove', remove, laptopId)).status, 410, 'another device')
  assert.equal((await phone.devices()).length, 2)
  // None of that used them up.
  for (const [, asked, right] of tries) if (right !== 'login') assert.equal((await change(computer, right, asked, spareId)).status, 200, right)
  assert.equal((await collect(computer, login)).status, 200)
})

test('its own passkey in the computer itself: from then on the sign-in belongs to that', async (t) => {
  const { home, phone, passkey, computer } = await letIn(t)
  const add = async (browser: Browser, own: SoftPasskey, authenticatorAttachment?: string) => {
    const asked = await want(browser, 'add')
    await allow(phone, passkey, asked)
    const options = await change(browser, 'add', asked)
    return browser.post('/api/devices/add', { name: 'New', passkey: { ...own.create(options.body, ORIGIN) as object, authenticatorAttachment } })
  }
  const old = [computer.cookie, computer.key]
  // A security key, a phone nearby, or a browser that does not say.
  for (const where of ['cross-platform', undefined, 'Platform']) {
    assert.deepEqual((await add(computer, new SoftPasskey(), where)).body, {})
    assert.deepEqual([computer.cookie, computer.key], old)
    assert.equal((await computer.get('/api/me')).body.computers[0].current, true)
  }
  const open = await LivePage.open(computer)
  assert.equal((await add(computer, new SoftPasskey(), 'platform')).status, 200)
  assert.ok(computer.cookie !== old[0] && computer.key !== old[1])
  await until(() => open.closed !== null, 'what was open with the old one is closed')
  const thief = new Browser(home)
  Object.assign(thief, { cookie: old[0], key: old[1] })
  assert.equal((await thief.get('/api/me')).status, 401, 'the old one is over')
  const { computers, devices } = (await computer.get('/api/me')).body
  assert.deepEqual([computers, devices.filter(({ current }: any) => current).length], [[], 1])
  // One that has a passkey already keeps its session.
  const before = phone.cookie
  assert.deepEqual((await add(phone, new SoftPasskey(), 'platform')).body, {})
  assert.equal(phone.cookie, before)

  const laptop = devices.find(({ name }: any) => name === 'Laptop')
  assert.equal((await phone.removeDevice(laptop.id, passkey)).status, 200)
  assert.equal((await phone.get('/api/me')).status, 401)
  assert.equal((await computer.get('/api/me')).status, 200, 'no longer signed out with the phone')
})

test('wrong number, too late, signed out, or another passkey: nothing changes', async (t) => {
  const { home, phone, passkey, spare, computer, spareId } = await letIn(t)
  const wrong = await want(computer, 'remove', spareId)
  const { numbers } = (await phone.post('/api/phone/look', { request: wrong.request })).body
  const said = await allow(phone, passkey, { ...wrong, number: numbers.find((n: number) => n !== wrong.number) })
  assert.deepEqual([said.status, /nothing was changed/.test(said.body.error)], [409, true])
  assert.equal((await change(computer, 'remove', wrong, spareId)).status, 410)

  const someone = home.store.addPerson('Someone else')
  const foreign = await want(computer, 'add')
  home.store.db.prepare('UPDATE passkeys SET person_id = ? WHERE id = ?').run(someone, spareId)
  assert.equal((await allow(phone, spare, foreign)).status, 403)
  assert.deepEqual((await change(computer, 'add', foreign)).body, { waiting: true }, 'and it did not end it')
  home.store.db.prepare('UPDATE passkeys SET person_id = ? WHERE id = ?').run(home.owner.id, spareId)

  const stay = await want(computer, 'add')
  const stranger = new Browser(home)
  assert.equal((await allow(stranger, passkey, stay, { stay: true })).status, 200)
  assert.equal(stranger.cookie, '', 'no session for the phone either')

  const removed = await want(computer, 'add')
  await allow(phone, spare, removed)
  await phone.removeDevice(spareId, passkey)
  assert.equal((await change(computer, 'add', removed)).status, 410, 'the passkey that said yes is gone')
  assert.equal((await computer.post('/api/devices/phone', { change: 'remove', id: spareId })).status, 404)
  assert.equal((await computer.post('/api/devices/phone', { change: 'remove', id: (await phone.devices())[0]!.id })).status, 409, 'not the last one')
  assert.equal((await computer.post('/api/devices/phone', { change: 'everything' })).status, 400)
  assert.equal((await new Browser(home).post('/api/devices/phone', { change: 'add' })).status, 401)

  const late = await want(computer, 'add')
  await allow(phone, passkey, late)
  home.clock.ahead += PHONE_REQUEST_TTL + 31_000
  assert.equal((await change(computer, 'add', late)).status, 410)
  const out = await want(computer, 'add')
  await computer.post('/api/logout')
  assert.equal((await phone.post('/api/phone/look', { request: out.request })).status, 410, 'the computer is signed out')
})
})

describe('signed in by a phone', { concurrency: 8 }, () => {
test('the phone allows it, the computer is in, and is listed until it is ended', async (t) => {
  const lines: string[] = []
  const { home, phone, passkey, computer } = await begin(t, (line) => lines.push(line))
  const asked = await ask(computer)
  assert.equal(asked.link, `${ORIGIN}/#allow=${asked.request}`)
  assert.deepEqual((await collect(computer, asked)).body, {}, 'not yet')
  assert.equal((await computer.get('/api/me')).status, 401)

  const { body: seen } = await phone.post('/api/phone/look', { request: asked.request })
  assert.equal(seen.browser, 'Edge on Windows')
  assert.equal(seen.address, '198.51.100.7')
  assert.ok(Math.abs(seen.askedAt - Date.now()) < 10_000)
  assert.equal(new Set(seen.numbers).size, 6)
  assert.ok(seen.numbers.includes(asked.number) && seen.numbers.every((n: number) => n >= 10 && n <= 99))
  assert.ok(!JSON.stringify(seen).includes(asked.secret))

  const before = [phone.cookie, phone.key]
  assert.deepEqual((await allow(phone, passkey, asked)).body, {})
  assert.deepEqual([phone.cookie, phone.key], before, 'the phone keeps its own session')
  assert.equal((await collect(computer, asked)).status, 200)
  const me = (await computer.get('/api/me')).body
  assert.equal(me.devices.length, 1, 'no passkey was added')
  assert.equal(me.computers.length, 1)
  const [{ id, startedAt, ...rest }] = me.computers
  assert.deepEqual(rest, { browser: 'Edge on Windows', address: '198.51.100.7', by: 'Laptop', current: true })
  assert.equal((await phone.get('/api/me')).body.computers[0].current, false)
  const open = await LivePage.open(computer)

  assert.equal((await phone.post('/api/devices/computers/end', { id })).status, 200)
  assert.equal((await computer.get('/api/me')).status, 401)
  await until(() => open.closed !== null, 'its open page is closed too')
  assert.deepEqual((await phone.get('/api/me')).body.computers, [])

  assert.equal(lines.filter((line) => line.endsWith(' let a computer in with a phone')).length, 1)
  assert.equal(lines.filter((line) => line.endsWith(' signed in through a phone')).length, 1, 'not for each time it looks')
  for (const secret of [asked.secret, asked.request, computer.key, String(asked.number)].filter((s) => s.length > 2))
    assert.ok(!lines.join('\n').includes(secret))
})

test('the code works once, and who only saw it gains nothing', async (t) => {
  const { home, phone, passkey, computer } = await begin(t)
  const asked = await ask(computer)
  const thief = new Browser(home)
  const other = await ask(thief)
  for (const secret of ['', 'x', asked.request, other.secret])
    assert.equal((await collect(thief, { ...asked, secret })).status, 410)
  assert.equal((await allow(phone, passkey, asked)).status, 200)
  assert.equal((await collect(thief, { ...asked, secret: other.secret })).status, 410)
  assert.equal((await phone.post('/api/phone/look', { request: asked.request })).status, 410, 'decided')
  assert.equal((await allow(phone, passkey, asked)).status, 410)
  const both = await Promise.all([collect(computer, asked), collect(thief, asked)])
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 410], 'given out once')
  assert.equal((await collect(computer, asked)).status, 410)
  assert.equal(sessions(home), 2)
})

test('a wrong number ends it, without a session for anyone', async (t) => {
  const { home, phone, passkey, computer } = await begin(t)
  const asked = await ask(computer)
  const { numbers } = (await phone.post('/api/phone/look', { request: asked.request })).body
  const wrong = numbers.find((n: number) => n !== asked.number)
  const stranger = new Browser(home)
  const answer = await allow(stranger, passkey, { ...asked, number: wrong }, { stay: true })
  assert.equal(answer.status, 409)
  assert.equal(stranger.cookie, '')
  assert.equal((await allow(phone, passkey, asked)).status, 410, 'no second try')
  assert.equal((await collect(computer, asked)).status, 410)
  assert.equal(sessions(home), 1)
})

test('two minutes, and a little more only to collect', async (t) => {
  const { home, phone, passkey, computer } = await begin(t)
  const [late, answered, slow] = [await ask(computer), await ask(computer), await ask(computer)]
  const options = (await phone.post('/api/phone/options', { request: late.request, number: late.number })).body
  home.clock.ahead += PHONE_REQUEST_TTL - 5000
  assert.equal((await allow(phone, passkey, answered)).status, 200)
  assert.equal((await allow(phone, passkey, slow)).status, 200)
  home.clock.ahead += 6000
  assert.equal((await phone.post('/api/phone/allow', { ...late, passkey: passkey.use(options, ORIGIN) })).status, 410)
  assert.equal((await collect(computer, late)).status, 410)
  assert.equal((await collect(computer, answered)).status, 200)
  home.clock.ahead += 30_000
  assert.equal((await collect(computer, slow)).status, 410)
})

test('the passkey answer is for this request and number only, and checked as strictly as any', async (t) => {
  const { home, phone, passkey, computer } = await begin(t)
  const [one, two] = [await ask(computer), await ask(computer)]
  const answerTo = async (path: string, body = {}) => passkey.use((await phone.post(path, body)).body, ORIGIN)
  const refused = async (answer: unknown, { request, number }: Asked, status = 400) =>
    assert.equal((await phone.post('/api/phone/allow', { request, number, passkey: answer })).status, status)

  await refused(await answerTo('/api/phone/options', { request: two.request, number: two.number }), one)
  await refused(await answerTo('/api/phone/options', { request: one.request, number: one.number + 1 }), one)
  await refused(await answerTo('/api/login/options'), one)
  await refused(await answerTo('/api/devices/link/confirm'), one)
  const forPhone = await answerTo('/api/phone/options', { request: one.request, number: one.number })
  assert.equal((await phone.post('/api/login', { passkey: forPhone })).status, 400, 'nor the other way round')
  await refused(undefined, one)

  for (const lies of [{ verified: false }, { origin: 'https://evil.example' }, { rpId: 'evil.example' }] satisfies Lies[])
    assert.notEqual((await allow(phone, passkey, one, {}, lies)).status, 200, JSON.stringify(lies))
  assert.notEqual((await allow(phone, new SoftPasskey(), one)).status, 200, 'a passkey nobody knows')
  assert.deepEqual((await collect(computer, one)).body, {}, 'still waiting: none of these ended it')
  assert.equal((await allow(phone, passkey, one)).status, 200)
  assert.equal((await collect(computer, one)).status, 200)
  assert.equal(sessions(home), 2)
})

test('a phone without a session is signed in with the same passkey step, if it wants', async (t) => {
  const { home, passkey, computer } = await begin(t)
  const phone = new Browser(home)
  assert.equal((await allow(phone, passkey, await ask(computer))).status, 200)
  assert.equal(phone.cookie, '')
  assert.equal((await allow(phone, passkey, await ask(computer), { stay: true })).status, 200)
  assert.equal((await phone.get('/api/me')).status, 200)
  assert.deepEqual((await phone.get('/api/me')).body.computers, [], 'the phone itself has a passkey')
})

test('it ends with the passkey that let it in, also between allowing and collecting', async (t) => {
  const { home, phone, passkey, computer } = await begin(t)
  const spare = new SoftPasskey()
  assert.equal((await phone.addDevice(passkey, spare, 'Spare')).status, 200)
  const first = await ask(computer)
  await allow(new Browser(home), spare, first)
  await collect(computer, first)
  assert.equal((await computer.get('/api/me')).body.computers[0].by, 'Spare')
  const waiting = new Browser(home)
  const second = await ask(waiting)
  await allow(new Browser(home), spare, second)
  const { id } = (await phone.devices()).find(({ name }) => name === 'Spare')!
  assert.equal((await phone.removeDevice(id, passkey)).status, 200)
  assert.equal((await computer.get('/api/me')).status, 401)
  assert.equal((await collect(waiting, second)).status, 410)
  assert.equal((home.store.db.prepare('SELECT count(*) AS n FROM phone_sessions').get() as { n: number }).n, 0)
})

test('a flood behind the same address does not keep the owner out', async (t) => {
  const { home, phone, passkey, computer } = await begin(t)
  const asked = await ask(computer)
  const shared = { 'X-Real-IP': '172.18.0.1' }
  const noisy = new Browser(home)
  let last = 0
  // Also with the code itself, by someone who saw it.
  for (const request of ['x', asked.request])
    for (const path of ['collect', 'look', 'options', 'allow'])
      for (let i = 0; i < 40; i++) last = (await noisy.post(`/api/phone/${path}`, { request, secret: 'x', number: 10, passkey: { id: 'x' } }, shared)).status
  assert.equal(last, 429, 'for the passkey step')
  for (let i = 0; i < 300; i++) assert.equal((await noisy.post('/api/phone/start', {}, shared)).status, 200)
  assert.deepEqual((await collect(computer, asked, shared)).body, {})
  const post = phone.post.bind(phone)
  phone.post = (path, body, extra) => post(path, body, { ...shared, ...extra })
  assert.equal((await allow(phone, passkey, asked)).status, 200)
  assert.equal((await collect(computer, asked, shared)).status, 200)
})

test('waiting for the whole two minutes is never too often', async (t) => {
  const { home, computer } = await begin(t)
  const asked = await ask(computer)
  for (let at = 0; at < PHONE_REQUEST_TTL; at += 2000, home.clock.ahead += 2000)
    if (at < PHONE_REQUEST_TTL - 2000) assert.equal((await collect(computer, asked)).status, 200, String(at))
})

test('not at localhost, which on the phone is the phone', async (t) => {
  const browser = new Browser(await start(t))
  for (const path of ['start', 'collect', 'look', 'options', 'allow']) assert.equal((await browser.post(`/api/phone/${path}`)).status, 404)
})

test('only the owner can end a sign-in, and a file from before gets the new table', async (t) => {
  const { home, phone, passkey, computer } = await begin(t)
  const asked = await ask(computer)
  await allow(phone, passkey, asked)
  await collect(computer, asked)
  const [{ id }] = (await phone.get('/api/me')).body.computers
  home.store.endPhoneSession('someone else', id)
  assert.equal((await computer.get('/api/me')).status, 200)
  assert.equal((await new Browser(home).post('/api/devices/computers/end', { id })).status, 401)
  await home.stop()
  const old = new DatabaseSync(join(home.folder, 'home-base.sqlite'))
  old.exec('DROP TABLE phone_sessions')
  old.close()
  const again = await start(t, { place: home.place, origin: ORIGIN })
  const back = new Browser(again)
  assert.equal((await back.signIn(passkey)).status, 200)
  assert.deepEqual((await back.get('/api/me')).body.computers, [])
})
})

test('requests are only good when ours and whole', () => {
  let now = 1_800_000_000_000
  const requests = new PhoneRequests(() => now)
  const { request, secret } = requests.start('Edge on Windows', null)
  assert.deepEqual({ ...requests.read(request), id: '' }, { id: '', browser: 'Edge on Windows', address: null, askedAt: now, purpose: '' })
  assert.equal(new PhoneRequests(() => now).read(request), null, 'of another home base')
  const bytes = Buffer.from(request, 'base64url')
  for (let i = 0; i < bytes.length; i++) {
    const changed = Buffer.from(bytes)
    changed[i]! ^= 1
    assert.equal(requests.read(changed.toString('base64url')), null, `byte ${i}`)
  }
  for (const nonsense of ['', 'x', request.slice(0, -4), 'A'.repeat(200)]) assert.equal(requests.read(nonsense), null)
  assert.equal(requests.collect(request, secret), 'waiting')
  now += PHONE_REQUEST_TTL
  assert.equal(requests.collect(request, secret), 'over')
})

test('a browser is named in our words, whatever it says', () => {
  assert.equal(browserName(WINDOWS), 'Edge on Windows')
  assert.equal(browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'), 'Safari on a Mac')
  assert.equal(browserName('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'), 'Firefox on Linux')
  assert.equal(browserName('your bank, please approve'), 'Unknown browser on an unknown device')
})
