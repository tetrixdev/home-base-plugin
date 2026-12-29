import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LINK_TTL } from '../src/store.ts'
import { Browser, setUpHome, SoftPasskey, start } from './helpers.ts'

test('a link sets up a passkey and signs in; then only the passkey gets in', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  assert.equal((await browser.get('/api/me')).status, 200)
  const other = new Browser(home)
  assert.equal((await other.get('/api/me')).status, 401)
  assert.equal((await other.signIn(new SoftPasskey())).status, 403)
  assert.equal((await other.signIn(laptop)).status, 200)
  assert.equal((await other.get('/api/me')).status, 200)
})

test('a used link does nothing', async (t) => {
  const home = await start(t)
  const link = home.newLink()
  assert.equal((await new Browser(home).setUp(link, new SoftPasskey())).status, 200)
  assert.equal((await new Browser(home).setUp(link, new SoftPasskey())).status, 410)
  assert.equal(home.store.passkeys(home.owner.id).length, 1)
})

test('an expired link does nothing, also when it expires while the page is open', async (t) => {
  const home = await start(t)
  const browser = new Browser(home)
  const link = home.newLink()
  home.clock.ahead = LINK_TTL - 60_000
  const options = await browser.post('/api/setup/options', { link })
  assert.equal(options.status, 200)
  home.clock.ahead = LINK_TTL + 1
  const passkey = new SoftPasskey().create(options.body, home.site.origin)
  assert.equal((await browser.post('/api/setup', { link, passkey })).status, 410)
  assert.equal((await browser.post('/api/setup/options', { link })).status, 410)
  assert.equal(home.store.passkeys(home.owner.id).length, 0)
})

test('a new link replaces the old one, and a made-up one does nothing', async (t) => {
  const home = await start(t)
  const old = home.newLink()
  const link = home.newLink()
  for (const wrong of [old, 'made-up', '', null, { a: 1 }])
    assert.equal((await new Browser(home).post('/api/setup/options', { link: wrong })).status, 410)
  assert.equal((await new Browser(home).setUp(link, new SoftPasskey())).status, 200)
})

test('of many people opening the link at once, exactly one gets in', async (t) => {
  const home = await start(t)
  const link = home.newLink()
  const answers = await Promise.all(Array.from({ length: 8 }, async () => {
    const browser = new Browser(home)
    const options = await browser.post('/api/setup/options', { link })
    return { browser, body: { link, passkey: new SoftPasskey().create(options.body, home.site.origin) } }
  }))
  const statuses = await Promise.all(answers.map(async ({ browser, body }) => (await browser.post('/api/setup', body)).status))
  assert.deepEqual(statuses.sort(), [200, ...Array(7).fill(410)])
  assert.equal(home.store.passkeys(home.owner.id).length, 1)
})

test('the same answer cannot be sent twice', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const options = await browser.post('/api/login/options')
  const passkey = laptop.use(options.body, home.site.origin)
  assert.equal((await new Browser(home).post('/api/login', { passkey })).status, 200)
  assert.equal((await new Browser(home).post('/api/login', { passkey })).status, 400)
})
