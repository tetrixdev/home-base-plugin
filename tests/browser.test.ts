/** The whole thing in a real browser, with passkey devices the browser imitates. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, test } from 'node:test'
import { LINK_TTL } from '../src/store.ts'
import { addAuthenticator, claudeShown, heading, linkOf, person, PHONE, press, setUp, shoot } from './browser-helpers.ts'
import { send, start } from './helpers.ts'

// Side by side: each has its own home base and its own browser window.
describe('in a browser', { concurrency: 4 }, () => {
test('from link to home, sign out, sign in, add and remove a device', async (t) => {
  const home = await start(t)
  const { page, devtools, device, problems } = await person(t)
  await setUp(page, home)
  assert.equal(page.url(), `${home.site.origin}/`, 'the link is gone from the address bar')
  assert.ok(await page.getByText('Other programs running under your account').isVisible())

  await page.reload()
  await claudeShown(page)

  await press(page, 'Devices and signing out')
  assert.ok(await page.getByRole('button', { name: /^Remove/ }).isDisabled(), 'the last one stays')
  await press(page, 'Sign out')
  await press(page, 'Sign in with a passkey')
  await claudeShown(page)

  // A security key as the second device. Confirm with the first one.
  await press(page, 'Devices and signing out')
  await press(page, 'Add a device')
  await press(page, 'Confirm')
  await page.getByLabel('Name for this device').fill('Spare <b>key</b>')
  await devtools.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: device, enabled: false })
  const spare = await addAuthenticator(devtools, 'usb')
  await press(page, 'Set up')
  await page.getByText('Spare <b>key</b>').waitFor()
  assert.equal(home.store.passkeys(home.owner.id).length, 2)

  await press(page, 'Remove Spare <b>key</b>')
  await press(page, 'Cancel')
  await press(page, 'Remove Spare <b>key</b>')
  await press(page, 'Confirm and remove')
  await page.getByRole('button', { name: 'Remove Spare <b>key</b>' }).waitFor({ state: 'detached' })
  assert.equal(home.store.passkeys(home.owner.id).length, 1)
  await devtools.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: spare })
  assert.deepEqual(problems, [])
})

test('the phone route: asks for a QR code, and gets in only with what the server accepts', async (t) => {
  const home = await start(t)
  const { page, devtools, device, problems } = await person(t)
  // What the browser is asked, just before it is asked.
  await page.addInitScript(() => {
    // The test browser itself says that it has no Bluetooth.
    (PublicKeyCredential as any).getClientCapabilities = async () => ({ hybridTransport: true })
    const asked: object[] = (window as any).asked = []
    for (const how of ['create', 'get'] as const) {
      const real = navigator.credentials[how].bind(navigator.credentials) as (options: any) => Promise<any>
      navigator.credentials[how] = (options: any) => {
        const { hints, authenticatorSelection, userVerification, allowCredentials } = options.publicKey
        asked.push({ how, hints: hints ?? [], attachment: authenticatorSelection?.authenticatorAttachment ?? null,
          verified: authenticatorSelection?.userVerification ?? userVerification, resident: authenticatorSelection?.residentKey,
          transports: allowCredentials?.map((c: any) => [...c.transports].sort()) })
        return real(options)
      }
    }
  })
  const last = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).asked.at(-1))))
  const PHONE_ROUTE = 'Use my phone over Bluetooth'
  const create = { how: 'create', verified: 'required', resident: 'required' }
  const get = { how: 'get', verified: 'required', attachment: null }

  // In the tests 'cable', the old name of hybrid, stands for the phone.
  const phone = await addAuthenticator(devtools, 'cable')
  const credentials = async (authenticatorId: string) => (await devtools.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length
  await page.goto(linkOf(home))
  await page.getByText('both need Bluetooth on').waitFor()
  await shoot(page, 'phone-route-setup')
  await devtools.send('WebAuthn.setUserVerified', { authenticatorId: phone, isUserVerified: false })
  await press(page, PHONE_ROUTE)
  await page.getByRole('alert').getByText('cancelled or took too long').waitFor()
  assert.equal(home.store.passkeys(home.owner.id).length, 0, 'also here not without fingerprint, face or PIN')
  await devtools.send('WebAuthn.setUserVerified', { authenticatorId: phone, isUserVerified: true })
  await press(page, PHONE_ROUTE)
  await claudeShown(page)
  assert.deepEqual(await last(), { ...create, hints: ['hybrid'], attachment: 'cross-platform' })
  assert.deepEqual([await credentials(phone), await credentials(device)], [1, 0], 'made on the phone, not on this computer')

  await press(page, 'Devices and signing out')
  await page.getByText('My phone').waitFor()
  await press(page, 'Sign out')
  await page.getByText('both need Bluetooth on').waitFor()
  await shoot(page, 'phone-route-login')
  await press(page, PHONE_ROUTE)
  await claudeShown(page)
  assert.deepEqual(await last(), { ...get, hints: ['hybrid'] })

  // Confirm with the phone, then this computer itself as the second device, by the normal button.
  await press(page, 'Devices and signing out')
  await press(page, 'Add a device')
  await shoot(page, 'phone-route-dialog')
  await press(page, PHONE_ROUTE)
  await page.getByLabel('Name for this device').fill('This computer')
  assert.deepEqual(await last(), { ...get, hints: ['hybrid'], transports: [['ble', 'hybrid']] }, 'as the browser gave them when it was made')
  await devtools.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: phone, enabled: false })
  await press(page, 'Set up')
  await page.getByRole('button', { name: 'Remove This computer' }).waitFor()
  assert.deepEqual(await last(), { ...create, hints: [], attachment: null })
  await press(page, 'Sign out')
  await press(page, 'Sign in with a passkey')
  await claudeShown(page)
  assert.deepEqual(await last(), { ...get, hints: [] })

  // And a phone as an added device.
  await press(page, 'Devices and signing out')
  await press(page, 'Add a device')
  await press(page, 'Confirm')
  await page.getByLabel('Name for this device').fill('Second phone')
  await devtools.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: phone })
  await addAuthenticator(devtools, 'cable')
  await press(page, PHONE_ROUTE)
  await page.getByText('Second phone').waitFor()
  assert.deepEqual(await last(), { ...create, hints: ['hybrid'], attachment: 'cross-platform' })
  assert.equal(home.store.passkeys(home.owner.id).length, 3)
  assert.deepEqual(problems, [])
})

test('a phone does not offer the phone route', async (t) => {
  const home = await start(t)
  for (const userAgent of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile']) {
    const { page } = await person(t, { userAgent })
    await page.goto(linkOf(home))
    await page.getByRole('button', { name: 'Set up my passkey' }).waitFor()
    assert.equal(await page.getByRole('button', { name: /phone/ }).count(), 0)
    assert.equal(await page.getByText('Bluetooth').count(), 0)
  }
})

test('passkeys for another address: says so instead of a button that cannot work', async (t) => {
  const home = await start(t)
  const { page } = await person(t)
  await setUp(page, home)
  home.store.endAllSessions()
  home.store.setNote(`passkeys-for:${home.owner.id}`, 'old.example.org')
  await page.goto(home.site.origin)
  await page.reload()
  await heading(page, 'New address')
  await page.getByText('./home-base reset').waitFor()
  assert.ok(!(await page.content()).includes('old.example.org'))
  assert.equal(await page.getByRole('button').count(), 0)
})

test('two people open the link: the second hears that someone may have been first', async (t) => {
  const home = await start(t)
  const [first, second] = await Promise.all([person(t), person(t)])
  const link = linkOf(home)
  await Promise.all([first, second].map(async ({ page }) => {
    await page.goto(link)
    await heading(page, 'Welcome')
  }))
  await press(first.page, 'Set up my passkey')
  await first.page.locator('iframe').waitFor()
  await press(second.page, 'Set up my passkey')
  await heading(second.page, 'This link has already been used')
  await second.page.getByText('someone else may have set this up').waitFor()
  await second.page.getByText('./home-base reset').waitFor()
  await second.page.reload()
  await heading(second.page, 'This link has already been used')
  assert.equal(home.store.passkeys(home.owner.id).length, 1)

  // The first person opening the link again just gets in.
  await first.page.goto(link)
  await first.page.locator('iframe').waitFor()
})

test('an expired link, a cancelled passkey and a home base that is not set up are explained', async (t) => {
  const home = await start(t)
  const { page, devtools, device } = await person(t)
  await page.goto(home.site.origin)
  await heading(page, 'Not set up yet')
  await page.getByText('./home-base link').waitFor()

  // Pasted into the same tab.
  await page.goto(linkOf(home))
  await heading(page, 'Welcome')
  await devtools.send('WebAuthn.setUserVerified', { authenticatorId: device, isUserVerified: false })
  await press(page, 'Set up my passkey')
  await page.getByRole('alert').getByText('cancelled or took too long').waitFor()
  await devtools.send('WebAuthn.setUserVerified', { authenticatorId: device, isUserVerified: true })
  home.clock.ahead = LINK_TTL + 1000
  await press(page, 'Set up my passkey')
  await page.getByRole('alert').getByText('has expired').waitFor()
  home.clock.ahead = 0
  await press(page, 'Set up my passkey')
  await page.locator('iframe').waitFor()
})

test('another program on this computer gets the cookie but cannot use it, nor the passkey', async (t) => {
  const home = await start(t)
  const { page, problems } = await person(t)
  await setUp(page, home)

  let cookies = ''
  const rogue = createServer((req, res) => {
    cookies ||= req.headers.cookie ?? ''
    res.setHeader('Content-Type', 'text/html').end('<h1>rogue</h1>')
  })
  await new Promise<void>((done) => rogue.listen(0, 'localhost', done))
  t.after(() => rogue.close())
  await page.goto(`http://localhost:${(rogue.address() as AddressInfo).port}/`)
  assert.match(cookies, /home_base_\d+=/, 'browsers send cookies to every port; this is why the key exists')

  const port = Number(new URL(home.site.origin).port)
  assert.equal((await send(port, 'GET', '/api/me', { Host: home.site.host, Cookie: cookies })).status, 401)
  assert.equal(await page.evaluate(() => localStorage.getItem('key')), null)

  // Requests its page sends to us, with the cookie.
  const before = home.store.db.prepare('SELECT count(*) n FROM sessions').get()!.n
  const outcome = await page.evaluate(async (origin) => {
    const tries = [
      fetch(`${origin}/api/me`, { credentials: 'include' }),
      fetch(`${origin}/api/logout`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      fetch(`${origin}/api/logout`, { method: 'POST', credentials: 'include', mode: 'no-cors', body: '{}' }).then((r) => { if (r.type === 'opaque') throw new Error('unreadable') }),
    ]
    return (await Promise.allSettled(tries)).map((r) => r.status)
  }, home.site.origin)
  assert.deepEqual(outcome, ['rejected', 'rejected', 'rejected'])
  assert.equal(home.store.db.prepare('SELECT count(*) n FROM sessions').get()!.n, before)

  // It can ask for the passkey, since that belongs to "localhost" too. We refuse the answer.
  const headers = { Host: home.site.host, Origin: home.site.origin, 'Content-Type': 'application/json' }
  const { body: options } = await send(port, 'POST', '/api/login/options', headers, '{}')
  const passkey = await page.evaluate(async (json) => {
    const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(json)
    return ((await navigator.credentials.get({ publicKey })) as PublicKeyCredential).toJSON()
  }, options)
  assert.equal((passkey as any).type, 'public-key', 'it did get an answer')
  assert.equal((await send(port, 'POST', '/api/login', headers, JSON.stringify({ passkey }))).status, 403)

  // It cannot show us inside its own page either.
  await page.evaluate((origin) => {
    document.body.append(Object.assign(document.createElement('iframe'), { src: origin }))
  }, home.site.origin)
  await assert.rejects(page.frameLocator('iframe').getByRole('button').first().waitFor({ timeout: 500 }))
  problems.length = 0
})

test('a section\'s frame is a stranger to the page around it', async (t) => {
  const home = await start(t)
  const { page } = await person(t)
  await setUp(page, home)
  const attempts = () => page.frames().at(-1)!.evaluate(async () => {
    const attempt = async (work: () => unknown) => { try { return String(await work()) } catch (error) { return (error as Error).name } }
    return {
      origin: String(window.origin),
      storage: await attempt(() => localStorage.getItem('key')),
      cookie: await attempt(() => document.cookie),
      around: await attempt(() => parent.document.body.innerHTML),
      session: await attempt(async () => (await fetch('/api/me')).status),
      passkey: await attempt(() => navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: 'localhost' } })),
    }
  })
  const expected = { origin: 'null', storage: 'SecurityError', cookie: 'SecurityError', around: 'SecurityError', session: 'TypeError' }
  const { passkey, ...framed } = await attempts()
  assert.deepEqual(framed, expected)
  assert.match(passkey, /NotAllowedError|SecurityError/)

  // Also when it is opened by itself, without our <iframe sandbox>.
  await page.goto(`${home.site.origin}${await page.locator('iframe').getAttribute('src')}`)
  const { around, passkey: _, ...alone } = await attempts()
  assert.deepEqual(alone, { origin: 'null', storage: 'SecurityError', cookie: 'SecurityError', session: 'TypeError' })
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).display), 'flex', 'its own style is loaded')
})

test('fits a phone, a wide screen, and the dark', async (t) => {
  const home = await start(t)
  const { page } = await person(t)
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.goto(linkOf(home))
  await heading(page, 'Welcome')
  await fits()
  await shoot(page, 'phone-welcome')
  await press(page, 'Set up my passkey')
  await claudeShown(page)
  await fits()
  await shoot(page, 'phone-claude')
  // Straight into Claude; the rest is behind one small button.
  assert.deepEqual(await page.getByRole('button').all().then((all) => Promise.all(all.map((each) => each.getAttribute('aria-label')))), ['Devices and signing out'])
  await press(page, 'Devices and signing out')
  await fits()
  await shoot(page, 'phone-devices')
  await page.emulateMedia({ colorScheme: 'dark' })
  await press(page, 'Add a device')
  await shoot(page, 'phone-add-dark')
  await press(page, 'Cancel')
  await page.setViewportSize({ width: 1200, height: 700 })
  await press(page, '← Claude')
  await claudeShown(page)
  await fits()
  await shoot(page, 'wide-dark')
})
})

test('what does not work any more is said on every page, until it was closed', async (t) => {
  let words: string | null = 'Dictating does not work with Claude Code 2.1.400.'
  const { page, problems } = await person(t)
  const home = await start(t, { notice: () => words })
  await setUp(page, home)
  await page.getByRole('status').getByText(words).waitFor()
  await shoot(page, 'notice')
  await page.locator('#notice').getByRole('button', { name: 'Close' }).click()
  await page.reload()
  await page.locator('iframe').waitFor()
  assert.ok(await page.locator('#notice').isHidden())
  words = 'The chat does not work with Claude Code 2.1.401.'
  await page.reload()
  await page.getByText(words).waitFor()
  assert.deepEqual(problems, [])
})
