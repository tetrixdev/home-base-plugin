/** Containers for other people, on home base's side. The part that root runs is pretended here: a socket that keeps what it heard. */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { clash, command, PLACE } from '../src/containers.ts'
import { setAddress, setManaged } from '../src/settings.ts'
import { Store } from '../src/store.ts'
import { cli } from './cli.ts'
import { setUpHome, SoftPasskey, tempFolder } from './helpers.ts'

/** As if it is switched on here. `answers`: whether that part runs. */
async function switchOn(t: TestContext, answers = true): Promise<any[]> {
  const before = { ...PLACE }, folder = tempFolder(t), heard: any[] = []
  t.after(() => Object.assign(PLACE, before))
  Object.assign(PLACE, { settings: folder, socket: join(folder, 'helper.sock') })
  writeFileSync(join(folder, 'home'), 'localhost\n')
  if (!answers) return heard
  const helper = createServer((socket) => socket.once('data', (data) => { heard.push(JSON.parse(String(data))); socket.end('{"ok": {}}\n') }))
  await new Promise<void>((done) => helper.listen(PLACE.socket, done))
  t.after(() => helper.close())
  return heard
}

test('off until someone switches it on, and only what root must run is shown', async (t) => {
  const folder = tempFolder(t)
  const asks = async (args: string) => { const run = cli(t, folder, args); return [await run.ended, run.output()] as const }
  assert.match((await asks('containers'))[1], /are off/)
  const [early, why] = await asks('containers people.example.org')
  assert.equal(early, 1)
  assert.match(why, /need an address for home base first/)
  assert.equal((await asks('address https://home.example.org'))[0], 0)
  for (const wrong of ['home.example.org', 'people.home.example.org', 'example.org']) assert.equal((await asks(`containers ${wrong}`))[0], 1, wrong)
  const [, said] = await asks('containers people.example.org')
  assert.match(said, /approve\.home\.example\.org and \*\.people\.example\.org/)
  assert.match(said, /sudo \S+\/containers\/install\.sh people\.example\.org home\.example\.org/)
  // Home base may not move under the people's names either.
  assert.equal((await asks('address https://home.people.example.org'))[0], 1)
  await asks('containers off')
  assert.match((await asks('containers'))[1], /are off/)
})

test('it cannot be switched on inside someone\'s container', async (t) => {
  const folder = tempFolder(t)
  const store = new Store(folder)
  setAddress(store, 'https://cabcdef.people.example.org')
  setManaged(store, 'https://cabcdef.people.example.org')
  store.close()
  const run = cli(t, folder, 'containers more.example.org')
  assert.equal(await run.ended, 1)
  assert.match(run.output(), /belong on that server/)
})

test('names beside each other are fine, also when one looks like the other', () => {
  clash('people.example.org', 'https://home.example.org')
  clash('home-people.example.org', 'https://people.example.org')
  assert.throws(() => clash('a.home.example.org', 'https://home.example.org'))
  assert.throws(() => clash('example.org', 'https://home.example.org'))
})

test('a folder with a quote in it cannot add to the command for root', (t) => {
  const before = PLACE.files
  t.after(() => { PLACE.files = before })
  PLACE.files = "/home/me/it's; rm x"
  assert.equal(command('people.example.org', 'https://home.example.org'), "sudo '/home/me/it'\\''s; rm x/install.sh' people.example.org home.example.org")
})

test('it tells which passkeys it has, and nothing else about them', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  await browser.addDevice(laptop, new SoftPasskey())
  const run = cli(t, home.folder, 'passkeys')
  assert.equal(await run.ended, 0)
  const keys = JSON.parse(run.output())
  assert.equal(keys.length, 2)
  for (const key of keys) assert.deepEqual(Object.keys(key), ['id', 'key'])
})

test('a removed device stops approving at once, and two always stay', async (t) => {
  const { browser, laptop } = await setUpHome(t)
  await browser.addDevice(laptop, new SoftPasskey(), 'Phone')
  await browser.addDevice(laptop, new SoftPasskey(), 'Tablet')
  const heard = await switchOn(t)
  const [, phone, tablet] = await browser.devices()
  const answer = await browser.removeDevice(tablet!.id, laptop)
  assert.deepEqual([answer.status, answer.body.warning], [200, undefined])
  assert.deepEqual(heard.map((one) => Object.keys(one)), [['do', 'id']])
  assert.equal(heard[0].do, 'forget')
  assert.equal((await browser.removeDevice(phone!.id, laptop)).status, 409)
  assert.equal((await browser.devices()).length, 2)
  assert.equal(heard.length, 1)
})

test('when that part does not answer, the device goes, and the page says what is left to do', async (t) => {
  const { browser, laptop } = await setUpHome(t)
  await browser.addDevice(laptop, new SoftPasskey(), 'Phone')
  await browser.addDevice(laptop, new SoftPasskey(), 'Tablet')
  await switchOn(t, false)
  const answer = await browser.removeDevice((await browser.devices())[2]!.id, laptop)
  assert.equal(answer.status, 200)
  assert.match(answer.body.warning, /sudo hbc link replace/)
  assert.equal((await browser.devices()).length, 2)
})

test('it only says that Claude is at work when it runs and was seen at work just now', async (t) => {
  const folder = join(tempFolder(t), 'data')
  mkdirSync(folder, { mode: 0o700 })
  const store = new Store(folder)
  store.setNote('busy', String(Date.now()))
  store.close()
  const run = cli(t, folder, 'busy')
  assert.equal(await run.ended, 1)
})
