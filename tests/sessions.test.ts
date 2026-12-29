import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { SESSION_IDLE, SESSION_MAX } from '../src/store.ts'
import { Browser, setUpHome, SoftPasskey, start } from './helpers.ts'

test('the cookie is out of reach of scripts and other websites', async (t) => {
  const { home, laptop } = await setUpHome(t)
  const cookie = (await new Browser(home).signIn(laptop)).headers['set-cookie'][0]
  assert.match(cookie, /; HttpOnly/)
  assert.match(cookie, /; SameSite=Strict/)
  assert.match(cookie, new RegExp(`^home_base_${home.site.host.split(':')[1]}=`))
})

test('the cookie without the key is worth nothing, nor the key without the cookie', async (t) => {
  const { home, browser } = await setUpHome(t)
  const thief = new Browser(home)
  thief.cookie = browser.cookie
  assert.equal((await thief.get('/api/me')).status, 401)
  assert.equal((await thief.post('/api/logout')).status, 401)
  thief.key = 'guess'
  assert.equal((await thief.get('/api/me')).status, 401)
  thief.cookie = ''
  thief.key = browser.key
  assert.equal((await thief.get('/api/me')).status, 401)
  assert.equal((await browser.get('/api/me')).status, 200)
})

test('signing out ends the session on the server', async (t) => {
  const { browser } = await setUpHome(t)
  const { cookie } = browser
  assert.equal((await browser.post('/api/logout')).status, 200)
  browser.cookie = cookie
  assert.equal((await browser.get('/api/me')).status, 401)
})

test('a session ends when unused for a day, and always after a week', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  home.clock.ahead = SESSION_IDLE + 1000
  assert.equal((await browser.get('/api/me')).status, 401)
  await browser.signIn(laptop)
  const begin = home.clock.ahead
  while (home.clock.ahead < begin + SESSION_MAX - SESSION_IDLE / 2) {
    assert.equal((await browser.get('/api/me')).status, 200)
    home.clock.ahead += SESSION_IDLE / 2
  }
  // Used until just before, or it would end for being unused.
  assert.equal((await browser.get('/api/me')).status, 200)
  home.clock.ahead = begin + SESSION_MAX + 1000
  assert.equal((await browser.get('/api/me')).status, 401)
})

test('no secret is on disk in readable form, and only the owner of the files can read them', async (t) => {
  const { home, browser } = await setUpHome(t)
  const link = home.newLink()
  assert.equal(statSync(home.folder).mode & 0o077, 0)
  const all = Buffer.concat(readdirSync(home.folder).filter((f) => f !== 'handed.key').map((f) => readFileSync(join(home.folder, f))))
  assert.equal(statSync(join(home.folder, 'handed.key')).mode & 0o777, 0, 'what unlocks the keys can be read by nobody as it is')
  assert.ok(all.includes('Laptop'), 'the search looks in the right place')
  for (const secret of [link, browser.key, browser.cookie.split('=')[1]!]) assert.ok(!all.includes(secret))
})

test('data from before, with a table of rights, goes on working', async (t) => {
  const { home, laptop } = await setUpHome(t)
  home.store.db.exec(`CREATE TABLE rights (
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (name IN ('manage', 'owner_chat')),
    PRIMARY KEY (person_id, name)
  ) STRICT;
  INSERT INTO rights SELECT id, 'manage' FROM people UNION SELECT id, 'owner_chat' FROM people`)
  await home.stop()
  const again = await start(t, { place: home.place })
  assert.equal(again.owner.id, home.owner.id)
  const later = new Browser(again)
  assert.equal((await later.get('/api/state')).body.empty, false)
  // At localhost another port is another address, but the passkey is for the name.
  assert.equal((await later.signIn(laptop)).status, 200)
  assert.deepEqual((await later.get('/api/me')).body.sections.map(({ id, title }: any) => ({ id, title })), [{ id: 'terminal', title: 'Claude' }])
  assert.deepEqual((await later.devices()).map(({ name }) => name), ['Laptop'])
})

test('a cookie with our name from another page neither blocks nor helps', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const { cookie } = browser
  const [name] = cookie.split('=')
  for (const Cookie of [`${name}=x; ${cookie}`, `${cookie}; ${name}=x`, `${name}=; ${name}=x; other=1; ${cookie}`])
    assert.equal((await browser.get('/api/me', { Cookie })).status, 200, Cookie)
  const other = new Browser(home)
  await other.signIn(laptop)
  assert.equal((await browser.get('/api/me', { Cookie: `${name}=x; ${other.cookie}` })).status, 401, 'a cookie of another session')
  // Which session is meant follows from the key, also when both cookies are there.
  assert.equal((await browser.post('/api/logout', {}, { Cookie: `${other.cookie}; ${cookie}` })).status, 200)
  assert.equal((await other.get('/api/me')).status, 200)
  assert.equal(home.store.db.prepare('SELECT count(*) n FROM sessions').get()!.n, 1)
})
