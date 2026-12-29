/** A call in a real browser with a microphone that plays a recording: the bar, its sound, and the conversation. */
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { after, before, describe, test, type TestContext } from 'node:test'
import type { Browser as Chrome, BrowserContextOptions, Page } from 'playwright-core'
import { person, press, shoot, linkOf, speaking } from './browser-helpers.ts'
import { FAKE_CLAUDE, start, until } from './helpers.ts'
import { soundPrograms } from './sound-programs.ts'

let chrome: Chrome
let recording: string
before(async () => { ({ chrome, recording } = await speaking('call')) })
after(async () => { await chrome?.close(); rmSync(recording, { force: true }) })

const inside = (page: Page) => page.frameLocator('iframe')
const button = (page: Page, name: string) => inside(page).getByRole('button', { name, exact: true })
const sees = (page: Page, text: string | RegExp) => inside(page).getByText(text).first().waitFor({ timeout: 12_000 })
const bar = (page: Page) => page.getByRole('region', { name: 'Call with Claude' })
const says = (page: Page, text: string | RegExp) => bar(page).getByText(text).first().waitFor({ timeout: 12_000 })
const box = (page: Page) => inside(page).getByLabel('Message for Claude')
const microphones = (page: Page) => page.evaluate(() => (window as any).heard?.getTracks().map((track: MediaStreamTrack) => `${track.readyState}${track.enabled ? '' : ' muted'}`).join())
async function begin(t: TestContext, options: BrowserContextOptions = {}) {
  const home = await start(t, { chat: true, env: soundPrograms(FAKE_CLAUDE) })
  const one = await person(t, { permissions: ['microphone'], ...options }, chrome)
  await one.page.addInitScript(() => {
    if (!navigator.mediaDevices) return
    const own = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (wanted) => Object.assign(window, { heard: await own(wanted) }).heard
  })
  await one.page.goto(linkOf(home))
  await press(one.page, 'Set up my passkey')
  await sees(one.page, 'What can Claude do for you?')
  return { home, ...one }
}

describe('a call, in a browser', { concurrency: 2 }, () => {
test('on a phone: talking, the words as messages, one of them put in the box, and hanging up', async (t) => {
  const { page, problems, home } = await begin(t, { hasTouch: true, isMobile: true, viewport: { width: 360, height: 640 } })
  await button(page, 'Call Claude').tap()
  await says(page, /^Claude listens/)
  await sees(page, /^english \d+ ms$/)
  await says(page, 'Claude is speaking')
  await shoot(page, 'call-speaking')
  await sees(page, /^I heard \d+ ms$/)
  await sees(page, 'In a call. What you type now goes to Claude after it.')
  for (const where of [page.mainFrame(), page.frames().at(-1)!]) assert.ok(await where.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button(page, 'Send as message').first().tap()
  assert.match(await box(page).inputValue(), /^english \d+ ms$/)
  assert.equal(home.starts().length, 1)
  await button(page, 'Send').tap()
  await sees(page, 'Goes after the call')
  await shoot(page, 'call-waiting')
  await bar(page).getByRole('button', { name: 'Hang up' }).tap()
  assert.ok(await bar(page).isHidden())
  assert.match(await microphones(page), /ended/)
  await sees(page, /^you said english \d+ ms/)
  await sees(page, 'Call of less than a minute.')
  assert.deepEqual(problems, [])
})
test('it goes on in another conversation and at the devices; muted is muted', async (t) => {
  const { page, home } = await begin(t)
  await button(page, 'Call Claude').click()
  await says(page, /^Claude listens/)
  await bar(page).getByRole('button', { name: 'Mute' }).click()
  assert.equal(await microphones(page), 'live muted')
  await inside(page).locator('#new').click()
  await sees(page, 'What can Claude do for you?')
  assert.ok(await button(page, 'Dictate').isVisible())
  await press(page, 'Devices and signing out')
  await page.getByRole('heading', { name: 'Devices' }).first().waitFor()
  await says(page, /You are muted/)
  await shoot(page, 'call-devices')
  await bar(page).getByRole('button', { name: 'Unmute' }).click()
  await says(page, 'Claude is speaking')
  assert.equal(home.starts().length, 1)
  await page.reload()
  await until(() => { try { process.kill(home.starts()[0].pid, 0); return false } catch { return true } }, 'closing the page hangs up', 9000)
})
test('a connection that hangs before Claude listens: it says so', async (t) => {
  const { page } = await begin(t)
  await page.routeWebSocket(/\/live\/voice$/, () => { /* It opens, and nothing ever comes. */ })
  await button(page, 'Call Claude').click()
  await says(page, 'There is no connection with home base. Try again.')
})
test('a connection that is away for a moment, and why a call cannot start', async (t) => {
  const { page, context } = await begin(t)
  await page.evaluate(() => { const Own = WebSocket; (window as any).WebSocket = class extends Own { constructor(...given: [string, string[]]) { super(...given); Object.assign(window, { line: this }) } } })
  await button(page, 'Call Claude').click()
  await says(page, /^Claude listens/)
  await context.setOffline(true)
  await page.evaluate(() => (window as any).line.close())
  await says(page, 'The connection is gone. Trying again…')
  await context.setOffline(false)
  await says(page, /Claude (listens|is speaking|is thinking)/)
  // Hung up, and at once again.
  await bar(page).getByRole('button', { name: 'Hang up' }).click()
  await button(page, 'Call Claude').click()
  await says(page, /^Claude listens/)
  await bar(page).getByRole('button', { name: 'Hang up' }).click()
  await inside(page).locator('#new').click()
  await box(page).fill('long')
  await button(page, 'Send').click()
  await sees(page, 'Claude is writing…')
  await button(page, 'Call Claude').click()
  await says(page, /Claude is at work here/)
  await shoot(page, 'call-refused')
  await bar(page).getByRole('button', { name: 'Close' }).click()
  assert.ok(await bar(page).isHidden())
})
})
