/** The Claude page in a real browser, at the size of a phone, with a stand-in for `claude`. */
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import type { Page } from 'playwright-core'
import { claudeShown, linkOf, person, press, setUp, shoot } from './browser-helpers.ts'
import { start, until } from './helpers.ts'

const TOUCH = { hasTouch: true, isMobile: true }
const inside = (page: Page) => page.frameLocator('iframe')
const button = (page: Page, name: string) => inside(page).getByRole('button', { name, exact: true })
const shows = (page: Page, text: string) => inside(page).locator('.xterm-rows').getByText(text).first().waitFor()
async function say(page: Page, text: string) {
  await inside(page).getByLabel('Message for Claude').fill(text)
  await button(page, 'Send').click()
}
async function begin(t: TestContext, options = {}) {
  const home = await start(t)
  const one = await person(t, { ...TOUCH, ...options })
  await setUp(one.page, home)
  return { home, ...one }
}

// Side by side: each has its own home base and its own browser window.
describe('in a browser', { concurrency: 4 }, () => {
test('on a phone: start, talk, keys, text size, stop, continue, start over', async (t) => {
  const { home, page, problems } = await begin(t)
  await shoot(page, 'terminal-start')
  await button(page, 'Start').click()
  await shows(page, 'Fake Claude')
  await say(page, 'hello from a phone')
  await shows(page, 'you said "hello from a phone"')
  await until(async () => await inside(page).getByLabel('Message for Claude').inputValue() === '')
  await shoot(page, 'terminal-phone')

  // The page's own terminal keeps quiet when a program asks the terminal something.
  await say(page, 'ask')
  await shows(page, 'key "\\u001b[?1;2c"')
  await say(page, 'asked')
  await shows(page, 'you said "asked"')
  assert.equal((await inside(page).locator('.xterm-rows').innerText()).split('?1;2c').length, 2)

  await button(page, 'Esc').click()
  for (const name of ['Up', 'Left', 'Tab', 'Ctrl+C']) await button(page, name).click()
  await shows(page, 'key "\\u001b[A"')
  await shows(page, 'key "\\u001b[D"')

  await say(page, 'size')
  await shows(page, 'size 4')
  const frame = page.frames().at(-1)!
  assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight))
  assert.ok(await frame.evaluate(() => { const box = document.getElementById('terminal')!; return box.scrollWidth <= box.clientWidth }), 'no sideways scrolling')
  assert.ok(await frame.evaluate(() => parseFloat(getComputedStyle(document.getElementById('text')!).fontSize) >= 16))
  await button(page, 'Larger text').click()
  await shows(page, 'now ')
  assert.equal(await page.evaluate(() => localStorage.getItem('textSize')), '15')

  await button(page, 'Stop').click()
  await button(page, 'Stop Claude').click()
  await inside(page).getByText('Claude has stopped').waitFor()
  await shoot(page, 'terminal-stopped')
  await button(page, 'Continue').click()
  await shows(page, 'Going on after')
  await button(page, 'Start over').click()
  await button(page, 'Yes, start over').click()
  await until(() => home.starts().length === 3)
  await inside(page).getByText('Claude is running').waitFor()
  assert.deepEqual(home.starts().map(({ args }) => args.includes('--resume')), [false, true, false])
  assert.deepEqual(problems, [])
})

test('a question at the start: the text waits in its box, and the keys answer', async (t) => {
  const { home, page } = await begin(t)
  writeFileSync(join(home.userHome, 'asks-auto'), '')
  await button(page, 'Start').click()
  await say(page, 'too early')
  await inside(page).getByText('Not sent: Claude is still starting, or asks something above.').waitFor()
  await shows(page, 'auto?')
  assert.equal(await inside(page).getByLabel('Message for Claude').inputValue(), 'too early')
  assert.equal(existsSync(join(home.userHome, 'answers')), false)
  await shoot(page, 'terminal-question')
  await button(page, 'Enter').click()
  await shows(page, '> ')
  await button(page, 'Send').click()
  await shows(page, 'you said "too early"')
  assert.equal(await inside(page).getByText('Not sent').isVisible(), false)
})

test('while Claude is busy: a message waits in sight; change, cancel, send now', async (t) => {
  const { page } = await begin(t)
  const box = inside(page).getByLabel('Message for Claude')
  await button(page, 'Start').click()
  await shows(page, 'Fake Claude')
  await say(page, 'work9000')
  await shows(page, 'word3')
  await say(page, 'This is a longer message, to see that it stays short in the list. '.repeat(4).trim())
  await inside(page).getByText('Will be sent when Claude is done:').waitFor()
  await until(async () => await box.inputValue() === '')
  await shoot(page, 'terminal-waiting')
  await box.fill('typed since')
  await button(page, 'Change').click()
  await until(async () => /^This is[^]*list\.\ntyped since$/.test(await box.inputValue()))
  await inside(page).getByText('Will be sent').waitFor({ state: 'detached' })
  await say(page, 'never mind')
  await button(page, 'Cancel').click()
  await inside(page).getByText('Will be sent').waitFor({ state: 'detached' })
  await say(page, 'right now')
  await button(page, 'Send now (interrupts Claude)').click()
  await shows(page, 'you said "right now"')
  await inside(page).getByText(/^(Sending|Will be sent)/).waitFor({ state: 'detached' })
  await say(page, 'work9000')
  await shows(page, 'word3')
  await say(page, 'for later')
  await inside(page).getByText('Will be sent').waitFor()
  await button(page, 'Stop').click()
  await button(page, 'Stop Claude').click()
  await inside(page).getByText('Claude has stopped').waitFor()
  await until(async () => await box.inputValue() === 'for later')

  await button(page, 'Start new').click()
  await box.waitFor()
  await shows(page, 'Fake Claude')
  await box.fill('')
  await say(page, 'work9000')
  await shows(page, 'word3')
  for (const each of ['first', 'second', 'third']) {
    await say(page, each)
    await until(async () => await box.inputValue() === '')
  }
  await box.fill('typed since')
  await button(page, 'Stop').click()
  await button(page, 'Stop Claude').click()
  await until(async () => await box.inputValue() === 'first\nsecond\nthird\ntyped since')
})

test('a dropped connection: said, nothing lost, and back by itself', async (t) => {
  const { home, page } = await begin(t)
  // Between the page and home base, so the test can cut it.
  let cut = () => {}
  let swallow = false
  await page.routeWebSocket(/\/live\//, (socket) => {
    const server = socket.connectToServer()
    server.onMessage((message) => { if (!swallow || !String(message).includes('"said"')) socket.send(message) })
    cut = () => { void socket.close(); void server.close() }
  })
  await page.reload()
  await claudeShown(page)
  await button(page, 'Start').click()
  await shows(page, 'Fake Claude')
  await say(page, 'clock')
  await shows(page, 'tick 2')
  await page.route('**/ticket', (route) => route.abort())
  // Cut before the answer that a message arrived.
  swallow = true
  await say(page, 'did this arrive?')
  await shows(page, 'did this arrive?')
  cut()
  await inside(page).getByText('Your message may not have arrived').waitFor()
  await inside(page).getByText('No connection with home base').waitFor()
  assert.ok(await button(page, 'Send').isDisabled())
  await inside(page).getByLabel('Message for Claude').fill('typed while offline')
  await shoot(page, 'terminal-offline')
  swallow = false
  await page.unroute('**/ticket')
  await inside(page).getByText('No connection').waitFor({ state: 'hidden', timeout: 8000 })
  await button(page, 'Send').click()
  await shows(page, 'typed while offline')
  assert.equal(await inside(page).getByText('Your message may not').isVisible(), false)
  assert.equal(home.starts().length, 1)
})

test('two devices at once, and signing out on one', async (t) => {
  const { home, page, devtools, device } = await begin(t)
  await button(page, 'Start').click()
  await shows(page, 'Fake Claude')
  const { credentials } = await devtools.send('WebAuthn.getCredentials', { authenticatorId: device })
  const wide = await person(t, { viewport: { width: 1200, height: 700 } })
  const { authenticatorId } = await wide.devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'usb', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await wide.devtools.send('WebAuthn.addCredential', { authenticatorId, credential: credentials[0]! })
  await wide.page.goto(home.site.origin)
  await press(wide.page, 'Sign in with a passkey')
  await shows(wide.page, 'Fake Claude')
  await say(wide.page, 'from the desk')
  await shows(page, 'you said "from the desk"')
  // Typing straight into the terminal, for those who like that.
  await inside(wide.page).locator('#terminal').click()
  await wide.page.keyboard.type('size')
  await wide.page.keyboard.press('Enter')
  await shoot(wide.page, 'terminal-wide')
  await shows(wide.page, 'size 1')
  await shoot(page, 'terminal-phone-shows-wide')
  // Used on the phone again: the phone's size.
  await inside(page).locator('#terminal').tap()
  await shows(page, 'now 4')

  await press(wide.page, 'Devices and signing out')
  await press(wide.page, 'Sign out')
  await wide.page.getByRole('button', { name: 'Sign in with a passkey' }).waitFor()
  assert.ok(await button(page, 'Send').isEnabled(), 'the phone is still signed in')
  home.store.endAllSessions()
  await page.getByRole('button', { name: 'Sign in with a passkey' }).waitFor()
})

test('lots of output, then scrolling back with a finger', async (t) => {
  const { page, devtools, problems } = await begin(t)
  await button(page, 'Start').click()
  await shows(page, 'Fake Claude')
  await say(page, 'lots')
  await inside(page).locator('.xterm-rows').getByText('all done').waitFor({ timeout: 20_000 })
  await say(page, 'still quick')
  await shows(page, 'you said "still quick"')
  const swipe = async (from: number, to: number) => {
    await devtools.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 150, y: from }] })
    for (let i = 1; i <= 10; i++) await devtools.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 150, y: from + (to - from) * i / 10 }] })
    await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await swipe(200, 400)
  await inside(page).locator('.xterm-rows').getByText('still quick').waitFor({ state: 'detached' })
  await swipe(400, 200)
  await shows(page, 'you said "still quick"')

  // A program that scrolls by itself gets a mouse wheel, also after coming back to the page.
  await say(page, 'mouse')
  await shows(page, 'full screen')
  await page.reload()
  await shows(page, 'full screen')
  await swipe(200, 300)
  await shows(page, 'key "\\u001b[<64;')
  assert.deepEqual(problems, [])
})

test('the sign-in link: broken over lines, opened or copied whole, and only by a tap', async (t) => {
  const home = await start(t)
  writeFileSync(join(home.userHome, 'signed-out'), '')
  const { page, context, problems } = await person(t, { ...TOUCH, permissions: ['clipboard-read', 'clipboard-write'] })
  await page.goto(linkOf(home))
  await press(page, 'Set up my passkey')
  await inside(page).getByText('Claude is not signed in yet').waitFor()
  await shoot(page, 'terminal-signed-out')
  await button(page, 'Start').click()
  const link = `https://claude.example/oauth/authorize?code=true&state=${'abcdefghij'.repeat(12)}END`
  await inside(page).getByText('Link: claude.example').waitFor()
  await shoot(page, 'terminal-link')
  await button(page, 'Open or copy').click()
  await page.getByRole('heading', { name: 'Open claude.example?' }).waitFor()
  await shoot(page, 'terminal-link-dialog')
  await press(page, 'Copy')
  await page.getByText('Copied.').waitFor()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link)
  await context.route('https://claude.example/**', (route) => route.fulfill({ body: 'the sign-in page' }))
  const [opened] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'Open' }).click()])
  await opened.waitForLoadState()
  assert.equal(opened.url(), link)
  assert.equal(await opened.evaluate(() => window.opener), null)
  await opened.close()
  await press(page, 'Close')

  await say(page, 'clip')
  await shows(page, 'clip done')
  await say(page, 'bad')
  await shows(page, 'bad done')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link, 'a program cannot copy')
  // Another window that sends messages is not listened to.
  await page.evaluate(() => postMessage({ show: 'text', text: 'from elsewhere' }, '*'))
  // Even the frame itself cannot get another kind of link shown.
  await page.frames().at(-1)!.evaluate(() => parent.postMessage({ show: 'links', links: ['javascript:alert(1)', 'data:text/html,x', 'nonsense'] }, '*'))
  await button(page, 'Copy text').click()
  await page.getByRole('heading', { name: 'Copy text' }).waitFor()
  assert.match(await page.getByLabel('Text on the screen').inputValue(), /clip done[^]*bad done/)
  await press(page, 'Copy all')
  await page.getByText('Copied.').waitFor()
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /bad done/)
  assert.deepEqual(problems, [])
})

test('output that freezes a terminal, and a link longer than the screen', async (t) => {
  const { page, problems } = await begin(t)
  await button(page, 'Start').click()
  await shows(page, 'Fake Claude')
  await say(page, 'counts')
  await shows(page, 'counted')
  await say(page, 'longlink')
  await inside(page).getByText('Link: claude.example').waitFor()
  await button(page, 'Open or copy').click()
  await page.getByText(`https://claude.example/${'a'.repeat(900)}END`, { exact: true }).waitFor()
  assert.deepEqual(problems, [])
})

test('nothing said yet: no Continue, and the text names the button that is there', async (t) => {
  const { home, page } = await begin(t)
  await button(page, 'Start').click()
  await shows(page, 'Fake Claude')
  await button(page, 'Stop').click()
  await button(page, 'Stop Claude').click()
  await button(page, 'Start').waitFor()
  assert.equal(await button(page, 'Continue').count(), 0)
  await button(page, 'Start').click()
  await until(() => home.starts().length === 2)
  await inside(page).getByText('Claude is running').waitFor()
  await say(page, 'something')
  await shows(page, 'you said "something"')
  writeFileSync(join(home.userHome, 'signed-out'), '')
  await button(page, 'Stop').click()
  await button(page, 'Stop Claude').click()
  await inside(page).getByText('Press Continue. Claude then asks').waitFor()
  await button(page, 'Start new').waitFor()
})

test('claude not installed: says what to do', async (t) => {
  const home = await start(t)
  home.env.PATH = '/usr/bin:/bin'
  const { page } = await person(t, TOUCH)
  await page.goto(linkOf(home))
  await press(page, 'Set up my passkey')
  await inside(page).getByText('Claude is not installed for the account').waitFor()
  await inside(page).getByText('install.sh').waitFor()
  await shoot(page, 'terminal-not-installed')
})
})
