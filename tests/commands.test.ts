import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Store } from '../src/store.ts'
import { cli, LINK, askLink } from './cli.ts'
import { Browser, FAKE_CLAUDE, LivePage, SoftPasskey, send, tempFolder, until, type Home } from './helpers.ts'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'

function pretendSetUp(folder: string): void {
  const store = new Store(folder)
  const { id } = store.owner()
  store.startSession(id, store.addPasskey(id, { credentialId: 'x', publicKey: new Uint8Array(1), counter: 0, transports: [] }, 'Laptop'))
  store.close()
}
function pretendSetUpSession(folder: string): void {
  const store = new Store(folder)
  const { id } = store.owner()
  store.startSession(id, store.passkeys(id)[0]!.id)
  store.close()
}
function look(folder: string) {
  const store = new Store(folder)
  const passkeys = store.passkeys(store.owner().id).length
  const sessions = store.db.prepare('SELECT count(*) n FROM sessions').get()!.n
  store.close()
  return { passkeys, sessions }
}

test('one command starts it and shows a link', async (t) => {
  const run = cli(t, join(tempFolder(t), 'new'), '', { terminal: true })
  const link = new URL(await run.sees(LINK))
  assert.match(run.output(), /Other programs running under your account/)
  const state = await send(Number(link.port), 'GET', '/api/state', { Host: link.host })
  assert.deepEqual([state.status, state.body.empty, state.body.localOnly], [200, true, true])
})

test('started as a service: no link or QR code in the log, only how to get one', async (t) => {
  for (const args of ['', 'address https://home.example.org']) {
    const folder = tempFolder(t)
    if (args) assert.equal(await cli(t, folder, args).ended, 0)
    const service = cli(t, folder, 'start')
    await service.sees(/To set up a passkey, run this: \.\/home-base link\n/)
    // Without a terminal too, because the owner's Claude may run it and show the link in the chat.
    const asked = cli(t, folder, 'link')
    assert.equal(await asked.ended, 0)
    assert.match(asked.output(), /#setup=[\w-]{43}/)
    if (args) assert.match(asked.output(), /scan it with your phone:\n\n[^]*[█▀▄ ]{40}/)
    service.child.kill('SIGTERM')
    assert.equal(await service.ended, 0)
    assert.doesNotMatch(service.output(), /setup=|scan|[█▀▄]/)
  }
})

test('"link" gives the address the running server has', async (t) => {
  const folder = tempFolder(t)
  const server = cli(t, folder, 'start')
  const { origin } = new URL(await askLink(t, folder, server))
  const run = cli(t, folder, 'link')
  assert.equal(new URL(await run.sees(LINK)).origin, origin)
  assert.equal(await run.ended, 0)
})

test('once set up, "link" gives no link', async (t) => {
  const folder = tempFolder(t)
  pretendSetUp(folder)
  for (const terminal of [false, true]) {
    const run = cli(t, folder, 'link', { terminal })
    assert.equal(await run.ended, 1)
    assert.match(run.output(), /already set up/)
    assert.doesNotMatch(run.output(), LINK)
  }
})

test('"reset" does nothing without a terminal, nor without the typed word', async (t) => {
  const folder = tempFolder(t)
  pretendSetUp(folder)
  const plain = cli(t, folder, 'reset')
  assert.equal(await plain.ended, 1)
  assert.match(plain.output(), /in your own terminal/)
  const no = cli(t, folder, 'reset', { terminal: true, input: 'no\r' })
  await no.sees(/continue: /)
  assert.equal(await no.ended, 1)
  for (const run of [plain, no]) assert.doesNotMatch(run.output(), LINK)
  assert.deepEqual(look(folder), { passkeys: 1, sessions: 1 })
})

test('"reset" in a terminal ends all sessions and gives a link; later links stay in the terminal too', async (t) => {
  const folder = tempFolder(t)
  pretendSetUp(folder)
  const reset = cli(t, folder, 'reset', { terminal: true, input: 'reset\r' })
  await reset.sees(/continue: /)
  await reset.sees(LINK)
  assert.equal(await reset.ended, 0)
  assert.deepEqual(look(folder), { passkeys: 0, sessions: 0 })

  const plain = cli(t, folder, 'link')
  assert.equal(await plain.ended, 1)
  assert.doesNotMatch(plain.output(), LINK)
  const start = cli(t, folder, 'start')
  await start.sees(/in your own terminal/)
  assert.doesNotMatch(start.output(), LINK)
  const terminal = cli(t, folder, 'link', { terminal: true })
  await terminal.sees(LINK)
})

test('starting ends old sessions, because another program may have used the port meanwhile', async (t) => {
  const folder = tempFolder(t)
  pretendSetUp(folder)
  await cli(t, folder, 'start').sees(/is running/)
  assert.deepEqual(look(folder), { passkeys: 1, sessions: 0 })
})

test('a port in use, a wrong port and a wrong command are explained', async (t) => {
  const folder = tempFolder(t)
  const first = cli(t, folder, 'start')
  const { port } = new URL(await askLink(t, folder, first))
  const second = cli(t, folder, 'start', { port: Number(port) })
  assert.equal(await second.ended, 1)
  assert.match(second.output(), /already in use/)
  const third = cli(t, folder, 'nonsense')
  assert.equal(await third.ended, 1)
  assert.match(third.output(), /Usage/)
  const fourth = cli(t, folder, 'start', { port: 99999 })
  assert.equal(await fourth.ended, 1)
})

for (const signal of ['SIGTERM', 'SIGKILL'] as const) test(`no claude is left running when home base ends by ${signal}`, async (t) => {
  const place = tempFolder(t)
  mkdirSync(join(place, 'user'))
  const run = cli(t, join(place, 'data'), '', { more: { HOME: join(place, 'user'), PATH: `${FAKE_CLAUDE}:${process.env.PATH}` } })
  const { origin, host, hash } = new URL(await askLink(t, join(place, 'data'), run))
  const browser = new Browser({ site: { origin, host } } as Home)
  await browser.setUp(hash.slice('#setup='.length), new SoftPasskey())
  const page = await LivePage.open(browser)
  await page.start()
  page.say('hello')
  await page.sees('you said "hello"')
  const starts = join(place, 'user/starts.jsonl')
  assert.ok(existsSync(starts))
  const { pid, umask } = JSON.parse(readFileSync(starts, 'utf8'))
  assert.equal(umask, process.umask(), 'the files Claude makes are not made stricter')
  assert.ok(!run.output().includes('hello'), 'nothing from the conversation is logged')
  run.child.kill(signal)
  assert.equal(await run.ended, signal === 'SIGTERM' ? 0 : null, 'ended by itself')
  await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 'claude is gone')
  // Nor anything that keeps the next one from starting, on the same port too.
  const next = cli(t, join(place, 'data'), '', { port: Number(new URL(origin).port) })
  await next.sees(/is running at/)
})

test('one home base per data folder; a second one changes nothing', async (t) => {
  const folder = tempFolder(t)
  pretendSetUp(folder)
  const first = cli(t, folder, 'start')
  const origin = (await first.sees(/http:\/\/localhost:\d+/))
  await first.sees(/Other programs/)
  pretendSetUpSession(folder)
  const second = cli(t, folder, 'start')
  assert.equal(await second.ended, 1)
  assert.ok(second.output().includes(`running at ${origin}.`), second.output())
  assert.doesNotMatch(second.output(), /HOME_BASE_PORT/, 'another port is not the way out')
  assert.equal(look(folder).sessions, 1, 'still signed in at the first')
  const reset = cli(t, folder, 'reset', { terminal: true, input: 'reset\r' })
  await reset.sees(/continue: /)
  assert.equal(new URL(await reset.sees(LINK)).origin, origin)
  await reset.ended
  assert.doesNotMatch(reset.output(), /not running/)

  first.child.kill('SIGKILL')
  await first.ended
  const third = cli(t, folder, 'start')
  await third.sees(/is running at/)
})

test('"link" says so when home base is not running', async (t) => {
  const run = cli(t, tempFolder(t), 'link')
  await run.sees(LINK)
  assert.equal(await run.ended, 0)
  assert.match(run.output(), /not running now. Start it first: \.\/home-base/)
})
