import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SignIn } from '../src/signin.ts'
import { Browser, setUpHome, SoftPasskey, start } from './helpers.ts'

test('adding a device takes an existing passkey', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const phone = new SoftPasskey()
  assert.equal((await browser.addDevice(new SoftPasskey(), phone)).status, 403)
  assert.equal((await browser.addDevice(laptop, phone)).status, 200)
  assert.deepEqual((await browser.devices()).map((d) => [d.name, d.current]), [['Laptop', true], ['Phone', false]])
  assert.equal((await new Browser(home).signIn(phone)).status, 200)
})

test('a stolen session alone, both halves, cannot add or remove a device', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  await browser.addDevice(laptop, new SoftPasskey())
  const thief = new Browser(home)
  thief.cookie = browser.cookie
  thief.key = browser.key
  const mine = new SoftPasskey()

  // Straight to the last step, with a question that was asked for something else.
  const login = await thief.post('/api/login/options')
  const asIfNew = mine.create({ ...login.body, rp: { id: 'localhost' } }, home.site.origin)
  assert.equal((await thief.post('/api/devices/add', { passkey: asIfNew })).status, 400)
  const [first] = await thief.devices()
  assert.equal((await thief.removeDevice(first!.id, mine)).status, 403)
  assert.equal((await thief.post('/api/devices/remove', { id: first!.id })).status, 400)
  assert.equal((await browser.devices()).length, 2)
})

test('a confirmation counts for one thing only', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  await browser.addDevice(laptop, new SoftPasskey())
  const [a, b] = await browser.devices()
  const origin = home.site.origin

  const forA = await browser.post('/api/devices/remove/confirm', { id: a!.id })
  assert.equal((await browser.post('/api/devices/remove', { id: b!.id, confirmation: laptop.use(forA.body, origin) })).status, 400)
  const forRemoval = await browser.post('/api/devices/remove/confirm', { id: b!.id })
  assert.equal((await browser.post('/api/devices/add/options', { confirmation: laptop.use(forRemoval.body, origin) })).status, 400)

  // Nor in another session of the same person.
  const other = new Browser(home)
  await other.signIn(laptop)
  const here = await browser.post('/api/devices/add/confirm')
  assert.equal((await other.post('/api/devices/add/options', { confirmation: laptop.use(here.body, origin) })).status, 400)
  assert.equal((await browser.devices()).length, 2)
})

test('removing a device ends its sessions at once and others stay', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const phone = new SoftPasskey()
  await browser.addDevice(laptop, phone)
  const onPhone = new Browser(home)
  await onPhone.signIn(phone)
  const { id } = (await browser.devices())[1]!
  assert.equal((await browser.removeDevice(id, laptop)).status, 200)
  assert.equal((await onPhone.get('/api/me')).status, 401)
  assert.equal((await onPhone.signIn(phone)).status, 403)
  assert.equal((await browser.get('/api/me')).status, 200)
})

test('the last device cannot be removed, also not by two removals at once', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const [only] = await browser.devices()
  assert.equal((await browser.removeDevice(only!.id, laptop)).status, 409)

  const phone = new SoftPasskey()
  await browser.addDevice(laptop, phone)
  const onPhone = new Browser(home)
  await onPhone.signIn(phone)
  const [a, b] = await browser.devices()
  const askA = await browser.post('/api/devices/remove/confirm', { id: b!.id })
  const askB = await onPhone.post('/api/devices/remove/confirm', { id: a!.id })
  const statuses = await Promise.all([
    browser.post('/api/devices/remove', { id: b!.id, confirmation: laptop.use(askA.body, home.site.origin) }),
    onPhone.post('/api/devices/remove', { id: a!.id, confirmation: phone.use(askB.body, home.site.origin) }),
  ].map(async (answer) => (await answer).status))
  assert.equal(statuses.filter((s) => s === 200).length, 1)
  assert.equal(home.store.passkeys(home.owner.id).length, 1)
})

test('a reset while a device is being added wins', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const asked = await browser.post('/api/devices/add/confirm')
  const options = await browser.post('/api/devices/add/options', { confirmation: laptop.use(asked.body, home.site.origin) })
  home.store.resetPerson(home.owner.id)
  const answer = await browser.post('/api/devices/add', { passkey: new SoftPasskey().create(options.body, home.site.origin) })
  assert.equal(answer.status, 401)
  assert.equal(home.store.passkeys(home.owner.id).length, 0)
})

test('a reset during the check of the new passkey itself wins too', async (t) => {
  const home = await start(t)
  const rules = new SignIn(home.store, home.site)
  const laptop = new SoftPasskey()
  const link = home.newLink()
  const secrets = await rules.setup(link, laptop.create(await rules.setupOptions(link), home.site.origin), 'Laptop')
  const session = home.store.findSession(secrets)!
  const options = await rules.addOptions(session, laptop.use(await rules.confirmAddOptions(session), home.site.origin))
  const adding = rules.add(session, new SoftPasskey().create(options, home.site.origin), 'Phone')
  home.store.resetPerson(home.owner.id)
  await assert.rejects(adding, { status: 401 })
  assert.equal(home.store.passkeys(home.owner.id).length, 0)
})
