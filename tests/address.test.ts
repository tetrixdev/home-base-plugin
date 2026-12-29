/** At an own address: what follows from it, the limits, the switch for the Claude page, and links for another device. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { encode } from 'uqr'
import { group, Limits } from '../src/limits.ts'
import { LoginQuestions } from '../src/login-questions.ts'
import { Problem } from '../src/problems.ts'
import { qrText } from '../src/qr.ts'
import { claudeOn, readAddress, setAddress, setClaude } from '../src/settings.ts'
import { DEVICE_LINK_TTL } from '../src/signin.ts'
import { Store } from '../src/store.ts'
import { askLink, cli } from './cli.ts'
import { Browser, LivePage, SoftPasskey, setUpHome, start, tempFolder, frameOf } from './helpers.ts'

const ORIGIN = 'https://home.example.org'
const PUBLIC_LINK = /https:\/\/home\.example\.org\/#setup=[\w-]{43}/

function store(t: TestContext) {
  const made = new Store(tempFolder(t))
  t.after(() => made.close())
  return made
}
const threads = (pid: number) => readdirSync(`/proc/${pid}/task`).map((id) => readFileSync(`/proc/${pid}/task/${id}/comm`, 'utf8').trim())
async function makeLink(browser: Browser, device: SoftPasskey) {
  const { body } = await browser.post('/api/devices/link/confirm')
  return browser.post('/api/devices/link', { confirmation: device.use(body, ORIGIN) })
}
async function join_(browser: Browser, link: string, device: SoftPasskey, name = 'Phone') {
  const options = await browser.post('/api/devices/join/options', { link })
  if (options.status !== 200) return options
  return browser.post('/api/devices/join', { link, name, passkey: device.create(options.body, ORIGIN) })
}

describe('an own address', { concurrency: 8 }, () => {
test('only a plain https name is an address', () => {
  assert.equal(readAddress('https://Home.Example.org/'), ORIGIN)
  assert.equal(readAddress('home.example.org'), ORIGIN)
  assert.equal(readAddress('https://home.example.org:443'), ORIGIN)
  assert.equal(readAddress('https://home.example.org:8443'), `${ORIGIN}:8443`)
  for (const wrong of ['http://home.example.org', 'https://home.example.org/path', 'https://home.example.org/?a', 'https://home.example.org/#a',
    'https://a:b@home.example.org', 'https://192.0.2.1', 'https://[2001:db8::1]', 'https://home', 'https://localhost', 'https://a.localhost',
    'https://*.example.org', 'https://home.example.org.', 'ftp://home.example.org', '', 'x y', 'https://home.example.org\nserver_name evil'])
    assert.throws(() => readAddress(wrong), Problem, wrong)
})

test('cookies, headers, Host, Origin and the WebSocket follow the address', async (t) => {
  const { home, browser } = await setUpHome(t, { origin: ORIGIN })
  const signedIn = await browser.signIn(new SoftPasskey())
  assert.equal(signedIn.status, 403)
  assert.match(browser.cookie, /^__Host-home_base=/)
  const page = await browser.get('/')
  assert.equal(page.status, 200)
  assert.match(page.headers['strict-transport-security'], /max-age=31536000/)
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(page.headers.server, undefined)
  assert.equal(page.headers['x-powered-by'], undefined)
  assert.match((await browser.get(await frameOf(browser, 'terminal'))).headers['content-security-policy'], /connect-src wss:\/\/home\.example\.org\/live\/terminal;/)
  for (const Host of [`localhost:${home.port}`, 'evil.example', '192.0.2.1', 'home.example.org:8443', 'sub.home.example.org']) {
    const refused = await browser.get('/', { Host, Accept: 'text/html' })
    assert.equal(refused.status, 421, Host)
    assert.ok(!JSON.stringify(refused.body).includes('example.org'), 'does not say what is here')
  }
  for (const Origin of ['http://home.example.org', 'https://home.example.org:8443', 'https://example.org', `http://localhost:${home.port}`, 'null'])
    assert.equal((await browser.post('/api/logout', {}, { Origin })).status, 403, Origin)
  assert.ok(!(await LivePage.open(browser)).refused)
  assert.ok((await LivePage.open(browser, { host: `localhost:${home.port}` })).refused)
  assert.ok((await LivePage.open(browser, { origin: ORIGIN })).refused)
})

test('at localhost nothing changes: no limit, no new headers, no link for another device', async (t) => {
  const { browser, laptop } = await setUpHome(t)
  const page = await browser.get('/')
  for (const name of ['strict-transport-security', 'permissions-policy', 'x-robots-tag']) assert.equal(page.headers[name], undefined)
  for (let i = 0; i < 100; i++) assert.equal((await browser.post('/api/login/options', {}, { 'X-Real-IP': '192.0.2.1' })).status, 200)
  assert.equal((await browser.signIn(laptop)).status, 200)
  assert.equal((await browser.post('/api/devices/link/confirm')).status, 404)
})

test('one client trying too often waits; others, and those signed in, do not notice', async (t) => {
  const lines: string[] = []
  const { home, browser, laptop } = await setUpHome(t, { origin: ORIGIN, log: (line) => lines.push(line) })
  const noisy = new Browser(home)
  const from = (ip: string) => ({ 'X-Real-IP': ip })
  const statuses = []
  const bad = async (ip: string, extra = {}) => (await noisy.post('/api/login', { passkey: { id: 'x' } }, { ...from(ip), ...extra })).status
  for (let i = 0; i < 60; i++) statuses.push(await bad('203.0.113.9'))
  assert.ok(statuses.slice(0, 30).every((status) => status === 400), statuses.join())
  assert.equal(statuses.at(-1), 429)
  // Other headers that a client can make up change nothing.
  for (const extra of [{ 'X-Forwarded-For': '198.51.100.1' }, { Forwarded: 'for=198.51.100.1' }, { 'CF-Connecting-IP': '198.51.100.1' }])
    assert.equal(await bad('203.0.113.9', extra), 429)
  assert.equal((await browser.get('/api/me', from('203.0.113.9'))).status, 200, 'signed in, from the same place')
  const options = await browser.post('/api/login/options', {}, from('198.51.100.7'))
  assert.equal((await browser.post('/api/login', { passkey: laptop.use(options.body, ORIGIN) }, from('198.51.100.7'))).status, 200)
  home.clock.ahead += 60_000
  assert.equal(await bad('203.0.113.9'), 400, 'after a while')

  assert.equal(lines.filter((line) => line.startsWith('203.0.113.9 was refused')).length, 3, 'refused, has to wait, and refused again a minute later')
  assert.ok(lines.includes('198.51.100.7 signed in'), lines.join('\n'))
})

test('behind one shared address a flood does not keep out the owner, in any browser, nor a link', async (t) => {
  const { home, browser, laptop } = await setUpHome(t, { origin: ORIGIN })
  const shared = { 'X-Real-IP': '172.18.0.1' }
  const at = (made: Browser) => {
    const post = made.post.bind(made)
    made.post = (path, body, extra) => post(path, body, { ...shared, ...extra })
    return made
  }
  const noisy = at(new Browser(home))
  const flood = async () => {
    for (const path of ['login', 'setup', 'setup/options', 'setup/check', 'devices/join', 'devices/join/options'])
      for (let i = 0; i < 40; i++) await noisy.post(`/api/${path}`, { link: 'x', passkey: { id: 'x' } })
    assert.equal((await noisy.post('/api/login', { passkey: { id: 'x' } })).status, 429)
  }
  await flood()
  assert.equal((await at(new Browser(home)).signIn(laptop)).status, 200, 'a browser that was never here')
  const { body } = await makeLink(browser, laptop)
  await flood()
  assert.equal((await join_(at(new Browser(home)), body.link.split('#add=')[1], new SoftPasskey())).status, 200)
  home.store.resetPerson(home.owner.id)
  const link = home.newLink()
  await flood()
  assert.equal((await at(new Browser(home)).post('/api/setup/check', { link })).body.works, true)
  assert.equal((await at(new Browser(home)).setUp(link, new SoftPasskey())).status, 200)
  // Someone who does know a passkey's number is still held back.
  const statuses = []
  for (let i = 0; i < 40; i++) statuses.push((await noisy.post('/api/login', { passkey: { id: home.store.passkeys(home.owner.id)[0]!.credentialId } })).status)
  assert.equal(statuses.at(-1), 429)
})

test('strangers are not told whether it is set up, and everyone can ask only for their own address', async (t) => {
  const home = await start(t, { origin: ORIGIN })
  const stranger = new Browser(home)
  const look = async () => JSON.stringify([(await stranger.get('/api/state')).body, (await stranger.get('/')).body,
    (await stranger.post('/api/setup/check', { link: 'x' })).body, (await stranger.post('/api/setup/options', { link: 'x' })).body,
    (await stranger.post('/api/login', { passkey: { id: 'x' } })).body])
  const before = await look()
  await new Browser(home).setUp(home.newLink(), new SoftPasskey())
  assert.equal(await look(), before)
  home.store.setNote(`passkeys-for:${home.owner.id}`, 'old.example.org')
  assert.equal(await look(), before)
  assert.deepEqual((await stranger.get('/api/address', { 'X-Real-IP': '2001:db8::7' })).body, { address: '2001:db8::7' })
  assert.equal((await new Browser(await start(t)).get('/api/address', { 'X-Real-IP': '192.0.2.1' })).status, 404, 'only behind a proxy')
})

test('the log cannot be filled: one line per range of addresses, and a limit for all together', async (t) => {
  const lines: string[] = []
  const home = await start(t, { origin: ORIGIN, log: (line) => lines.push(line) })
  const noisy = new Browser(home)
  const bad = (ip: string) => noisy.post('/api/login', { passkey: { id: 'x' } }, { 'X-Real-IP': ip })
  for (let i = 0; i < 50; i++) await bad(`2001:db8::${i.toString(16)}`)
  assert.equal(lines.length, 2, 'refused, and has to wait')
  for (let i = 0; i < 200; i++) await bad(`2001:db8:0:${i.toString(16)}::1`)
  assert.equal(lines.length, 31)
  assert.match(lines.at(-1)!, /Many more/)
  home.clock.ahead += 60_000
  await bad('192.0.2.1')
  assert.equal(lines.length, 32, 'and it goes on after a minute')
})

test('a flood of sign-in questions does not push out somebody else\'s', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const mine = await browser.post('/api/login/options')
  const stranger = new Browser(home)
  for (let i = 0; i < 700; i++) await stranger.post('/api/login/options')
  const answer = laptop.use(mine.body, home.site.origin)
  assert.equal((await browser.post('/api/login', { passkey: answer })).status, 200)
  assert.equal((await browser.post('/api/login', { passkey: answer })).status, 400, 'but only once')
})

test('questions are only good when ours, in time and new', () => {
  let now = 1_800_000_000_000
  const questions = new LoginQuestions(() => now)
  const ask = () => Buffer.from(questions.ask('a')).toString('base64url')
  const one = ask()
  assert.ok(questions.isOpen(one, 'a') && questions.use(one, 'a'))
  assert.ok(!questions.isOpen(one, 'a') && !questions.use(one, 'a'))
  const forged = Buffer.from(ask(), 'base64url')
  forged[0]! ^= 1
  assert.ok(!questions.isOpen(forged.toString('base64url'), 'a'))
  assert.ok(!questions.isOpen(`${ask()}=`, 'a'), 'another spelling of the same')
  assert.ok(!new LoginQuestions(() => now).isOpen(ask(), 'a'), 'of another home base')
  assert.ok(!questions.isOpen(ask(), 'b') && !questions.use(ask(), 'b'), 'for something else')
  const late = ask()
  now += 5 * 60_000
  assert.ok(!questions.isOpen(late, 'a'))
  for (const nonsense of ['', 'x', '\0'.repeat(75)]) assert.ok(!questions.isOpen(nonsense, 'a'))
})

test('a range of IPv6 addresses is one client, and a crowd locks out nobody', () => {
  const limits = new Limits(() => 0)
  const all = (clients: string[]) => clients.map((client) => limits.allow(group(client)))
  assert.ok(all(Array.from({ length: 30 }, (_, i) => `2001:db8:1:2:${i.toString(16)}::1`)).every(Boolean))
  assert.deepEqual(all(['2001:db8:1:2::ffff', '2001:0db8:0001:0002:1:2:3:4', '2001:db8:1:3::1', '2001:db8::1']), [false, false, true, true])
  assert.equal(group('::ffff:192.0.2.1'), '192.0.2.1')
  assert.equal(group('::FFFF:c000:0201'), '192.0.2.1')
  assert.equal(group('0:0:0:0:0:ffff:192.0.2.1'), '192.0.2.1')
  assert.notEqual(group('::ffff:192.0.2.1'), group('::ffff:192.0.2.2'))
  assert.equal(group('::1'), '0:0:0:0::/64')
  for (let i = 0; i < 25_000; i++) limits.allow(`10.${i >> 16}.${(i >> 8) & 255}.${i & 255}`)
  assert.ok(limits.allow('192.0.2.1'))
})

test('a proxy that does not say who the client is still works, and is told once', async (t) => {
  const lines: string[] = []
  const { browser, laptop } = await setUpHome(t, { origin: ORIGIN, log: (line) => lines.push(line) })
  assert.equal((await browser.signIn(laptop)).status, 200)
  await browser.post('/api/login/options', {}, { 'X-Real-IP': 'x\r'.trim() + '<b>' })
  assert.equal(lines.filter((line) => line.includes('X-Real-IP')).length, 1)
  assert.ok(!lines.join().includes('<b>'))
})

test('a link for another device: confirmed first, works once, ends with the session', async (t) => {
  const lines: string[] = []
  const { home, browser, laptop } = await setUpHome(t, { origin: ORIGIN, log: (line) => lines.push(line) })
  const phone = new Browser(home)
  const secretOf = (made: any) => made.body.link.split('#add=')[1] as string

  assert.equal((await phone.post('/api/devices/link/confirm')).status, 401)
  assert.equal((await browser.post('/api/devices/link')).status, 400, 'not without a passkey check')
  const { body: other } = await browser.post('/api/devices/add/confirm')
  assert.equal((await browser.post('/api/devices/link', { confirmation: laptop.use(other, ORIGIN) })).status, 400, 'nor with one for something else')

  const made = await makeLink(browser, laptop)
  assert.match(made.body.link, /^https:\/\/home\.example\.org\/#add=[\w-]{43}$/)
  const phoneKey = new SoftPasskey()
  assert.equal((await join_(phone, secretOf(made), phoneKey)).status, 200)
  assert.deepEqual((await phone.devices()).map(({ name, current }) => [name, current]), [['Laptop', false], ['Phone', true]])
  assert.equal((await join_(new Browser(home), secretOf(made), new SoftPasskey())).status, 410, 'a second time')
  assert.equal((await new Browser(home).signIn(phoneKey)).status, 200)

  const replaced = await makeLink(browser, laptop)
  const second = await makeLink(browser, laptop)
  assert.equal((await join_(phone, secretOf(replaced), new SoftPasskey())).status, 410, 'replaced by a newer one')
  await browser.post('/api/devices/link/drop')
  assert.equal((await join_(phone, secretOf(second), new SoftPasskey())).status, 410, 'the window was closed')
  const late = await makeLink(browser, laptop)
  home.clock.ahead += DEVICE_LINK_TTL
  assert.equal((await join_(phone, secretOf(late), new SoftPasskey())).status, 410, 'too late')
  const left = await makeLink(browser, laptop)
  const options = await phone.post('/api/devices/join/options', { link: secretOf(left) })
  await browser.post('/api/logout')
  assert.equal((await phone.post('/api/devices/join', { link: secretOf(left), passkey: new SoftPasskey().create(options.body, ORIGIN) })).status, 410, 'signed out meanwhile')
  assert.equal(home.store.passkeys(home.owner.id).length, 2)
  // Not a way in for a first passkey, nor the other way round.
  assert.equal((await phone.post('/api/setup/options', { link: secretOf(left) })).status, 410)
  for (const secret of [made, second, late, left].map(secretOf)) assert.ok(!lines.join().includes(secret), 'not in the log')
})

test('the QR code in the terminal has every square right', () => {
  const link = `${ORIGIN}/#setup=${'a'.repeat(43)}`
  const { size, data } = encode(link, { ecc: 'M', border: 4 })
  const lines = qrText(link, false).split('\n')
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const light = y % 2 ? '█▄' : '█▀'
    assert.equal(!light.includes(lines[y >> 1]![x]!), data[y]![x], `${x},${y}`)
  }
  assert.match(qrText(link, true), /^\x1b\[38;5;231;48;5;16m/)
})

test('the switch: off by itself at a public address, and never carried along to one', (t) => {
  const it = store(t)
  assert.equal(claudeOn(it), true)
  setAddress(it, ORIGIN)
  assert.equal(claudeOn(it), false)
  setClaude(it, true)
  setAddress(it, ORIGIN)
  assert.equal(claudeOn(it), true, 'the same address again changes nothing')
  setAddress(it, 'https://other.example.org')
  assert.equal(claudeOn(it), false, 'chosen for the old address only')
  setClaude(it, false)
  setAddress(it, null)
  assert.equal(claudeOn(it), false, 'off stays off')
  setClaude(it, true)
  setAddress(it, ORIGIN)
  assert.equal(claudeOn(it), false, 'chosen at localhost')
})

test('off means off: no page, ticket, connection or process', async (t) => {
  const place = tempFolder(t)
  const data = join(place, 'data')
  mkdirSync(join(place, 'user'))
  const { FAKE_CLAUDE } = await import('./helpers.ts')
  const more = { HOME: join(place, 'user'), PATH: `${FAKE_CLAUDE}:${process.env.PATH}` }
  const off = cli(t, data, 'claude off')
  assert.equal(await off.ended, 0)
  const run = cli(t, data, '', { more })
  const { origin, host, hash } = new URL(await askLink(t, data, run))
  const browser = new Browser({ site: { origin, host } } as any)
  await browser.setUp(hash.slice('#setup='.length), new SoftPasskey())
  const me = (await browser.get('/api/me')).body
  assert.deepEqual(me.sections.map(({ id }: any) => id), [])
  assert.match(me.hint, /claude on/)
  const terminal = await frameOf(browser, 'terminal')
  for (const path of [terminal, `${terminal}all.js`, `${terminal}all.css`]) assert.equal((await browser.get(path)).status, 404, path)
  for (const path of ['open', 'ticket']) assert.equal((await browser.post(`/api/sections/terminal/${path}`)).status, 404, path)
  assert.ok((await LivePage.open(browser, { ticket: 'x'.repeat(43) })).refused)
  // Nor anything it brings along: a program, the copy of its screen, the file with its conversation.
  assert.equal(readFileSync(`/proc/${run.child.pid}/task/${run.child.pid}/children`, 'utf8'), '')
  assert.deepEqual(threads(run.child.pid!).filter((name) => name === 'WorkerThread'), [], 'no worker')
  assert.deepEqual(readdirSync(data).filter((name) => /conversation/.test(name)), [])
  assert.ok(!existsSync(join(place, 'user/starts.jsonl')) && !existsSync(join(place, 'user/claude-workspace')))
})

test('the commands: from localhost to an address and back, with passkeys', async (t) => {
  const data = join(tempFolder(t), 'data')
  const first = cli(t, data, 'address http://home.example.org')
  assert.equal(await first.ended, 1)
  assert.match(first.output(), /must start with https/)

  const local = cli(t, data, '')
  const { origin, host, hash } = new URL(await askLink(t, data, local))
  await new Browser({ site: { origin, host } } as any).setUp(hash.slice('#setup='.length), new SoftPasskey())
  const set = cli(t, data, 'address home.example.org')
  assert.equal(await set.ended, 0)
  for (const said of [/Stop it and start it again/, /The address is https:\/\/home\.example\.org\n/, /Your passkeys are for localhost\. They do not work at home\.example\.org/,
    /home-base reset/, /address off/, /The Claude page is off/, /proxy_set_header X-Real-IP \$remote_addr;/, /proxy_pass http:\/\/unix:\/.+\/data\/proxy\/web\.sock:;/, /sh setup\/nginx-container\.sh home\.example\.org/])
    assert.match(set.output(), said)
  assert.equal(local.child.exitCode, null, 'the running one goes on as it was')
  local.child.kill('SIGTERM')
  await local.ended

  const run = cli(t, data, '')
  await run.sees(/They do not work at home\.example\.org/)
  assert.match(run.output(), /running at https:\/\/home\.example\.org, through your own nginx/)
  assert.doesNotMatch(run.output(), /Port|localhost:/)
  const socket = join(data, 'proxy/web.sock')
  assert.equal(statSync(data).mode & 0o777, 0o700, 'other accounts of this machine cannot come near')
  assert.equal(statSync(join(data, 'proxy')).mode & 0o777, 0o755)
  assert.equal(statSync(socket).mode & 0o777, 0o666)
  const reset = cli(t, data, 'reset', { terminal: true, input: 'reset\r' })
  await reset.sees(/continue: /)
  await reset.sees(PUBLIC_LINK)
  await reset.ended
  assert.match(reset.output(), /scan it with your phone/)
  assert.match(reset.output(), /[█▀▄ ]{40}/)

  // A crash leaves the socket behind; the next start puts a new one in the same folder.
  const folder = statSync(join(data, 'proxy')).ino
  run.child.kill('SIGKILL')
  await run.ended
  assert.ok(existsSync(socket))
  const next = cli(t, data, '')
  await next.sees(/is running at https/)
  await new Promise<void>((done, fail) => { const c = connect(socket, () => { c.destroy(); done() }).on('error', fail) })
  assert.equal(statSync(join(data, 'proxy')).ino, folder, 'the container holds on to this folder')
  next.child.kill('SIGTERM')
  assert.equal(await next.ended, 0)
  const off = cli(t, data, 'address off')
  await off.ended
  assert.match(off.output(), /only reached on this machine/)
  await cli(t, data, '').sees(/running at http:\/\/localhost/)
})

test('"claude on" at an address says what that means; a too long path is explained', async (t) => {
  const data = join(tempFolder(t), 'data')
  await cli(t, data, 'address https://home.example.org').ended
  const on = cli(t, data, 'claude on')
  assert.equal(await on.ended, 0)
  assert.match(on.output(), /Whoever gets in at https:\/\/home\.example\.org can do there whatever your account can do/)
  const long = join(tempFolder(t), 'x'.repeat(100))
  await cli(t, long, 'address https://home.example.org').ended
  const run = cli(t, long, '')
  assert.equal(await run.ended, 1)
  assert.match(run.output(), /too long for a socket/)
})
})
