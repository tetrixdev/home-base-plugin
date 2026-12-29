/** The whole way at an own https address: a real nginx with the lines we print, and a real browser. */
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test, type TestContext } from 'node:test'
import type { Page } from 'playwright-core'
import { encode } from 'uqr'
import { claudeShown, heading, launch, person, press, shoot } from './browser-helpers.ts'
import { askLink, cli } from './cli.ts'
import { FAKE_CLAUDE, tempFolder, until } from './helpers.ts'
import { ANOTHER, NAME, nginx, noNginx } from './nginx.ts'

const LINK = /https:\/\/home\.example\.org\/#setup=[\w-]{43}/
/** Whether the QR code on the page has exactly the squares of this link. */
async function showsCode(page: Page, link: string) {
  const { size, data } = encode(link, { ecc: 'M', border: 4 })
  const shown = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  for (const [, x, y] of (await page.locator('.qr path').getAttribute('d'))!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) shown[Number(y)]![Number(x)] = true
  assert.deepEqual(shown, data)
  assert.equal(await page.locator('.qr').getAttribute('viewBox'), `0 0 ${size} ${size}`)
}
const inside = (page: Page) => page.frameLocator('iframe')

async function begin(t: TestContext, { claude = false } = {}) {
  const place = tempFolder(t)
  const data = join(place, 'data')
  mkdirSync(join(place, 'user'))
  const more = { HOME: join(place, 'user'), PATH: `${FAKE_CLAUDE}:${process.env.PATH}` }
  const lines = cli(t, data, `address https://${NAME}`)
  await lines.ended
  if (claude) await cli(t, data, 'claude on').ended
  const proxy = await nginx(t, lines.output())
  const home = cli(t, data, '', { more })
  const link = await askLink(t, data, home, LINK)
  const browser = await launch(proxy.browserFlags)
  t.after(() => browser.close())
  return { place, proxy, home, link, browser }
}
/** Not a browser: sends any name and headers, from any of this computer's own addresses. */
function ask(port: number, path: string, headers: Record<string, string>, { from = '127.0.0.1', body = undefined as string | undefined } = {}) {
  return new Promise<{ status: number; text: string }>((done, fail) => {
    request({ host: '127.0.0.1', port, path, localAddress: from, method: body === undefined ? 'GET' : 'POST', headers, rejectUnauthorized: false, servername: NAME, agent: false }, (res) => {
      let text = ''
      res.on('data', (chunk) => (text += chunk)).on('end', () => done({ status: res.statusCode!, text }))
    }).on('error', fail).end(body)
  })
}

describe('behind nginx', { concurrency: 4, skip: noNginx }, () => {
test('in a folder nginx already has: no restart, and whatever is missing only costs our own site', async (t) => {
  const place = tempFolder(t)
  const conf = join(place, 'conf.d')
  const folder = join(conf, 'home-base')
  const data = join(place, 'data')
  const proxy = await nginx(t, null, conf)
  const see = async (path = '/api/address') => (await ask(proxy.port, path, { Host: NAME })).status
  const another = async () => assert.equal((await ask(proxy.port, '/', { Host: ANOTHER })).text, 'another site')
  await another()

  // Made with the printed command. Here without an administrator, so with our own group.
  const missing = cli(t, data, `address https://${NAME} ${folder}`)
  assert.equal(await missing.ended, 1)
  assert.match(missing.output(), /is not there yet/)
  assert.ok(missing.output().includes(`-g 101 -m 710 ${folder}\n`))
  mkdirSync(folder)
  for (const [mode, code] of [[0o755, 1], [0o711, 1], [0o700, 1], [0o710, 0]] as const) {
    chmodSync(folder, mode)
    const again = cli(t, data, 'address')
    assert.equal(await again.ended, code, `${mode.toString(8)}: ${again.output()}`)
  }
  const lines = cli(t, data, 'address')
  await lines.ended
  assert.match(lines.output(), /proxy_pass http:\/\/unix:\/etc\/nginx\/conf\.d\/home-base\/web\.sock:;/)
  assert.doesNotMatch(lines.output(), /volume|recreate/)
  // Whatever stands in our folder is not read as settings.
  writeFileSync(join(folder, 'broken.conf'), 'nonsense')

  proxy.add(lines.output())
  await until(async () => (await see()) === 502, 'nginx knows the site, home base is still off')
  await another()
  let home = cli(t, data, '')
  await home.sees(/To set up a passkey/)
  assert.equal(await see(), 200, 'home base after nginx')
  assert.equal(statSync(join(folder, 'web.sock')).mode & 0o777, 0o666)
  assert.equal(statSync(folder).mode & 0o777, 0o710)

  home.child.kill('SIGKILL')
  await home.ended
  assert.equal(await see(), 502, 'a socket left by a crash')
  await another()
  home = cli(t, data, '')
  await home.sees(/To set up a passkey/)
  assert.equal(await see(), 200)
  await another()
  home.child.kill('SIGTERM')
  await home.ended

  chmodSync(folder, 0o755)
  const open = cli(t, data, '')
  assert.equal(await open.ended, 1)
  assert.match(open.output(), /right owner or rights/)
})

test('first passkey on a phone, Claude over the live connection, and a second device by QR link', async (t) => {
  const { link, proxy, home, browser, place } = await begin(t, { claude: true })
  const phone = await person(t, { hasTouch: true, isMobile: true, permissions: ['clipboard-read', 'clipboard-write'] }, browser)
  await phone.page.goto(link)
  await press(phone.page, 'Set up my passkey')
  await claudeShown(phone.page)
  assert.equal(await phone.page.getByText('Other programs running under your account').isVisible(), false)
  const [cookie] = await phone.context.cookies()
  assert.deepEqual([cookie!.name, cookie!.secure, cookie!.httpOnly, cookie!.sameSite, cookie!.domain, cookie!.path],
    ['__Host-home_base', true, true, 'Strict', NAME, '/'])

  await inside(phone.page).getByRole('button', { name: 'Start', exact: true }).click()
  await inside(phone.page).locator('.xterm-rows').getByText('Fake Claude').waitFor()
  await inside(phone.page).getByLabel('Message for Claude').fill('through the proxy')
  await inside(phone.page).getByRole('button', { name: 'Send' }).click()
  await inside(phone.page).locator('.xterm-rows').getByText('you said "through the proxy"').waitFor()

  await press(phone.page, 'Devices and signing out')
  await press(phone.page, 'Add a device')
  await press(phone.page, 'Another phone or computer')
  await press(phone.page, 'Confirm')
  await phone.page.getByRole('img', { name: 'QR code with the link' }).waitFor()
  await shoot(phone.page, 'address-qr')
  await press(phone.page, 'Copy the link')
  await phone.page.getByText('Copied.').waitFor()
  const added = await phone.page.evaluate(() => navigator.clipboard.readText())
  assert.match(added, /^https:\/\/home\.example\.org\/#add=/)
  await showsCode(phone.page, added)

  const desk = await person(t, {}, browser)
  await desk.page.goto(added)
  await heading(desk.page, 'Add this device')
  await shoot(desk.page, 'address-join')
  await desk.page.getByLabel('Name for this device').fill('Desk')
  await press(desk.page, 'Set up my passkey')
  await inside(desk.page).getByText('Claude is running').waitFor()
  assert.equal(desk.page.url(), `https://${NAME}/`)
  await heading(phone.page, 'Device added')
  await phone.page.getByText('Desk now has a passkey').waitFor()
  await desk.page.goto(added)
  await inside(desk.page).getByText('Claude is running').waitFor()

  const stranger = await person(t, {}, browser)
  await stranger.page.goto(added)
  await press(stranger.page, 'Set up my passkey')
  await stranger.page.getByRole('alert').getByText('already used').waitFor()

  assert.deepEqual([...phone.problems, ...desk.problems], [])
  const secrets = [link.split('=')[1]!, added.split('=')[1]!, cookie!.value]
  const logged = proxy.log() + home.output()
  for (const secret of secrets) assert.ok(!logged.includes(secret), 'no secret in a log, of nginx either')
  assert.match(home.output(), /UTC {2}127\.0\.0\.1 set up the first passkey\n/)
  assert.match(home.output(), /added a device with a link\n/)
  assert.ok(readFileSync(join(place, 'user/starts.jsonl'), 'utf8').includes('claude-workspace'))
})

test('a computer without a passkey is signed in by the phone, with two browsers at once', async (t) => {
  const { link, proxy, home, browser } = await begin(t)
  const phone = await person(t, { hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' }, browser)
  await phone.page.goto(link)
  await phone.page.getByLabel('Name for this device').fill('Pixel')
  await press(phone.page, 'Set up my passkey')
  await heading(phone.page, 'Devices')

  // As on a computer without Bluetooth, where the browser says so.
  const desk = await person(t, { viewport: { width: 1200, height: 800 } }, browser)
  await desk.devtools.send('WebAuthn.disable')
  const hybrid = (can: boolean | undefined) => desk.page.addInitScript((value) => {
    (PublicKeyCredential as any).getClientCapabilities = async () => ({ hybridTransport: value })
  }, can)
  await hybrid(undefined)
  await desk.page.goto(`https://${NAME}/`)
  await desk.page.getByRole('button', { name: 'Use my phone over Bluetooth' }).waitFor()
  await shoot(desk.page, 'by-phone-login')
  await hybrid(false)
  await desk.page.reload()
  await desk.page.getByRole('button', { name: 'Sign in with my phone' }).waitFor()
  assert.equal(await desk.page.getByText('Bluetooth').count(), 0)

  /** What a camera would read from the QR code, which is compared with the drawing on the screen. */
  const scan = async (button: string) => {
    const [answer] = await Promise.all([desk.page.waitForResponse(/phone\/start/), press(desk.page, button)])
    const { request, secret, number } = await answer.json()
    const url = `https://${NAME}/#allow=${request}`
    await desk.page.getByRole('img', { name: 'QR code for your phone' }).waitFor()
    await showsCode(desk.page, url)
    assert.equal(await desk.page.locator('.number').textContent(), String(number))
    return { url, secret, number: String(number) }
  }
  const first = await scan('Sign in with my phone')
  await shoot(desk.page, 'by-phone-code')
  await phone.page.goto(first.url)
  await heading(phone.page, 'Sign in a computer?')
  await phone.page.getByText('Chrome on Linux').waitFor()
  await phone.page.getByText('Address 127.0.0.1').waitFor()
  await phone.page.getByText(`Go on only if you yourself opened ${NAME} on that computer.`).waitFor()
  await shoot(phone.page, 'by-phone-choose')
  const numbers = await phone.page.locator('.numbers button').allTextContents()
  await press(phone.page, numbers.find((number) => number !== first.number)!)
  await heading(phone.page, 'Not signed in')
  await shoot(phone.page, 'by-phone-wrong')
  await desk.page.getByRole('alert').getByText('This code has ended').waitFor()

  // Again, now with a phone that has a passkey but no session.
  await press(phone.page, 'Go to home base')
  await press(phone.page, 'Sign out')
  await phone.page.getByRole('button', { name: 'Sign in with a passkey' }).waitFor()
  assert.equal(await phone.page.getByRole('button', { name: /phone/ }).count(), 0, 'no use on a phone')
  const second = await scan('New code')
  await phone.page.goto(second.url)
  // Cancelled at the passkey: the same code can be tried again.
  await phone.devtools.send('WebAuthn.setUserVerified', { authenticatorId: phone.device, isUserVerified: false })
  await press(phone.page, second.number)
  await phone.page.getByRole('alert').getByText('cancelled or took too long').waitFor()
  await phone.devtools.send('WebAuthn.setUserVerified', { authenticatorId: phone.device, isUserVerified: true })
  await press(phone.page, second.number)
  await heading(phone.page, 'Done')
  await heading(desk.page, 'Devices')
  await desk.page.getByText('This is where you are now.').waitFor()
  await desk.page.getByText('Let in with Pixel').waitFor()
  assert.equal(await desk.page.getByText('Signed in with this one.').count(), 0)
  await shoot(desk.page, 'by-phone-devices')

  await press(phone.page, 'Go to home base')
  await phone.page.getByText('Signed in with this one.').waitFor()
  await press(phone.page, 'End Chrome on Linux')
  await phone.page.getByRole('heading', { name: 'Signed in with a phone' }).waitFor({ state: 'detached' })
  await desk.page.reload()
  await desk.page.getByRole('button', { name: 'Sign in with my phone' }).waitFor()

  await phone.page.goto(second.url)
  await heading(phone.page, 'This code does not work any more')
  assert.deepEqual([...phone.problems, ...desk.problems], [])
  const logged = proxy.log() + home.output()
  for (const { url, secret } of [first, second])
    for (const hidden of [url.split('=')[1]!, secret]) assert.ok(!logged.includes(hidden), 'no secret in a log, of nginx either')
  assert.match(home.output(), /signed in through a phone\n/)
})

test('a computer that a phone let in: its own passkey and removing one, confirmed on the phone', async (t) => {
  const { link, home, browser, place } = await begin(t)
  const phone = await person(t, { hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' }, browser)
  await phone.page.goto(link)
  await phone.page.getByLabel('Name for this device').fill('Pixel')
  await press(phone.page, 'Set up my passkey')
  await heading(phone.page, 'Devices')
  const desk = await person(t, { viewport: { width: 1200, height: 800 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0' }, browser)
  await desk.page.addInitScript(() => { (PublicKeyCredential as any).getClientCapabilities = async () => ({ hybridTransport: false }) })
  await desk.page.goto(`https://${NAME}/`)
  /** Presses it on the computer, and says yes on the phone. */
  const byPhone = async (button: string, title: string, name: string, choose = (number: string, _: string[]) => number) => {
    const [answer] = await Promise.all([desk.page.waitForResponse(/\/(phone\/start|devices\/phone)$/), press(desk.page, button)])
    const { request, number } = await answer.json()
    await desk.page.getByRole('img', { name: 'QR code for your phone' }).waitFor()
    await showsCode(desk.page, `https://${NAME}/#allow=${request}`)
    await shoot(desk.page, `confirm-${name}-desk`)
    await phone.page.goto(`https://${NAME}/#allow=${request}`)
    await phone.page.getByRole('heading', { name: title, exact: true }).waitFor()
    await shoot(phone.page, `confirm-${name}-phone`)
    await press(phone.page, choose(String(number), await phone.page.locator('.numbers button').allTextContents()))
  }
  await byPhone('Sign in with my phone', 'Sign in a computer?', 'login')
  await heading(phone.page, 'Done')
  await heading(desk.page, 'Devices')

  await press(desk.page, 'Add a device')
  const choices = desk.page.locator('.choices button')
  assert.deepEqual(await choices.allTextContents(), ['This one, or a security key', 'Another phone or computer', 'Cancel'])
  await press(desk.page, 'This one, or a security key')
  assert.equal(await desk.page.locator('dialog .row .main').textContent(), 'Confirm with my phone')
  await desk.page.getByRole('button', { name: 'Confirm here' }).waitFor()
  await shoot(desk.page, 'confirm-choose')
  // The wrong number changes nothing, and it can be asked again.
  await byPhone('Confirm with my phone', 'Add a passkey to Edge on Windows?', 'add', (right, all) => all.find((one) => one !== right)!)
  await phone.page.getByText('so nothing was changed').waitFor()
  await desk.page.getByRole('alert').getByText('This code has ended').waitFor()
  await byPhone('New code', 'Add a passkey to Edge on Windows?', 'add')
  await phone.page.getByText('Go on at the computer.').waitFor()
  await desk.page.getByText('Confirmed. Now set up a passkey on this computer').waitFor()
  await shoot(desk.page, 'confirm-set-up')
  assert.equal(await desk.page.getByLabel('Name for this device').inputValue(), 'Windows computer')
  await press(desk.page, 'Set up')
  await desk.page.getByText('Signed in with this one.').waitFor()
  assert.equal(await desk.page.getByText('Signed in with a phone').count(), 0)
  await shoot(desk.page, 'confirm-own')

  // A link for another device too.
  await press(desk.page, 'Add a device')
  await press(desk.page, 'Another phone or computer')
  await byPhone('Confirm with my phone', 'Let Edge on Windows add another device?', 'link')
  await desk.page.getByRole('img', { name: 'QR code with the link' }).waitFor()
  await press(desk.page, 'Close')
  // The answer that says it is gone gets lost on the way.
  const db = new DatabaseSync(join(place, 'data/home-base.sqlite'))
  db.exec("INSERT INTO passkeys SELECT 'old-one', person_id, 'other', public_key, counter, transports, 'Old tablet', created_at - 864000000, NULL FROM passkeys LIMIT 1")
  db.close()
  await desk.page.reload()
  await press(desk.page, 'Remove Old tablet')
  await desk.page.evaluate(() => {
    const real = window.fetch
    window.fetch = async (...asked) => {
      const answer = await real(...asked)
      if (!String(asked[0]).endsWith('devices/remove') || !answer.ok || (await answer.clone().json()).waiting) return answer
      window.fetch = real
      Object.assign(window, { lost: true })
      throw new TypeError('lost')
    }
  })
  await byPhone('Confirm with my phone', 'Remove Old tablet?', 'lost')
  await desk.page.getByRole('button', { name: 'Remove Old tablet' }).waitFor({ state: 'detached', timeout: 8000 })
  assert.deepEqual([await desk.page.evaluate(() => (window as any).lost), await desk.page.locator('dialog').count()], [true, 0])

  await press(desk.page, 'Remove Windows computer')
  await byPhone('Confirm with my phone', 'Remove Windows computer?', 'remove')
  await desk.page.getByRole('button', { name: 'Sign in with my phone' }).waitFor()
  assert.deepEqual([...phone.problems, ...desk.problems], [])
  const count = (what: RegExp) => home.output().match(what)?.length
  assert.deepEqual([count(/removed a device\n/g), count(/made a link/g), count(/confirmed a change with a phone\n/g)], [2, 1, 4], 'not for each time it looks')
})

test('without the Claude page: only the devices, and it says how to turn it on', async (t) => {
  const { link, browser, proxy, home } = await begin(t)
  const { page, problems } = await person(t, { permissions: ['clipboard-read', 'clipboard-write'] }, browser)
  await page.goto(link)
  await press(page, 'Set up my passkey')
  await heading(page, 'Devices')
  assert.equal(await page.getByRole('button', { name: 'Claude' }).count(), 0)
  await page.getByText('The Claude page is off').waitFor()
  await shoot(page, 'address-devices')

  // Closing the window with the QR code ends its link.
  await press(page, 'Add a device')
  await press(page, 'Another phone or computer')
  await press(page, 'Confirm')
  await press(page, 'Copy the link')
  await page.getByText('Copied.').waitFor()
  const link2 = await page.evaluate(() => navigator.clipboard.readText())
  await Promise.all([page.waitForResponse(/link\/drop/), press(page, 'Close')])
  const other = await person(t, {}, browser)
  await other.page.goto(link2)
  await press(other.page, 'Set up my passkey')
  await other.page.getByRole('alert').getByText('already used').waitFor()
  assert.deepEqual(problems, [])

  // The link again, and the page without one: neither says more than it must.
  const again = await person(t, {}, browser)
  await again.page.goto(link)
  await heading(again.page, 'This link does not work any more')
  await shoot(again.page, 'address-dead-link')
  await again.page.goto(`https://${NAME}/`)
  await again.page.reload()
  await again.page.getByText('No passkey for this address yet?').waitFor()
  await shoot(again.page, 'address-login')
  await page.getByText('Home base sees you at the address 127.0.0.1.').waitFor()

  const { port } = proxy
  assert.equal((await ask(port, '/api/address', { Host: NAME, 'X-Real-IP': '198.51.100.99' }, { from: '127.0.0.4' })).text, '{"address":"127.0.0.4"}')
  // A wrong name, and names made up in headers.
  assert.equal((await ask(port, '/', { Host: 'evil.example' })).status, 421)
  assert.ok(!(await ask(port, '/', { Host: 'evil.example', Accept: 'text/html' })).text.includes(NAME))
  assert.equal((await ask(port, '/', { Host: 'evil.example', 'X-Forwarded-Host': NAME, Forwarded: `host=${NAME}` })).status, 421)
  assert.equal((await ask(port, '/frames/terminal/', { Host: NAME })).status, 404)

  // One client, whatever it says about itself; then another one.
  const post = { Host: NAME, Origin: `https://${NAME}`, 'Content-Type': 'application/json' }
  let last = 0
  for (let i = 0; i < 40; i++)
    last = (await ask(port, '/api/login', { ...post, 'X-Real-IP': `198.51.100.${i}`, 'X-Forwarded-For': `198.51.100.${i}` }, { from: '127.0.0.2', body: '{}' })).status
  assert.equal(last, 429)
  assert.equal((await ask(port, '/api/login/options', post, { from: '127.0.0.3', body: '{}' })).status, 200)
  await home.sees(/127\.0\.0\.2 was refused: Too many attempts/)
  assert.ok(!home.output().includes('198.51.100'))
})
})
