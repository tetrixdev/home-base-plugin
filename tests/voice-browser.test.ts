/** Dictation in a real browser with a microphone that plays a recording: the button, and where the words land. */
import assert from 'node:assert/strict'
import { mkdirSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test, type TestContext } from 'node:test'
import type { Browser as Chrome, BrowserContextOptions, Page } from 'playwright-core'
import { linkOf, person, press, shoot, speaking } from './browser-helpers.ts'
import { FAKE_CLAUDE, start, until } from './helpers.ts'
import { soundPrograms } from './sound-programs.ts'

let chrome: Chrome
let recording: string
before(async () => { ({ chrome, recording } = await speaking('dictate')) })
after(async () => { await chrome?.close(); rmSync(recording, { force: true }) })

const inside = (page: Page) => page.frameLocator('iframe')
const button = (page: Page, name: string) => inside(page).getByRole('button', { name, exact: true })
const sees = (page: Page, text: string | RegExp) => inside(page).getByText(text).first().waitFor({ timeout: 12_000 })
const box = (page: Page) => inside(page).getByLabel('Message for Claude')
const holds = (page: Page, what: RegExp) => until(async () => what.test(await box(page).inputValue()), `${what} in the box`, 12_000)
async function begin(t: TestContext, { env = soundPrograms(FAKE_CLAUDE), allowed = true, ...options }: BrowserContextOptions & { env?: Record<string, string>; allowed?: boolean } = {}) {
  const home = await start(t, { chat: true, env })
  const one = await person(t, { ...(allowed && { permissions: ['microphone'] }), ...options }, chrome)
  await one.page.goto(linkOf(home))
  await press(one.page, 'Set up my passkey')
  await sees(one.page, 'What can Claude do for you?')
  return { home, ...one }
}

describe('dictation, in a browser', { concurrency: 3 }, () => {
test('on a Dutch phone: the words land at the cursor, and are not sent', async (t) => {
  const { page, problems, home } = await begin(t, { hasTouch: true, isMobile: true, locale: 'nl-NL' })
  await box(page).fill('before after')
  await box(page).evaluate((element: HTMLTextAreaElement) => { element.setSelectionRange(6, 6) })
  await button(page, 'Dictate').tap()
  await sees(page, 'Speak now. Claude is starting and catches up.')
  assert.ok(await button(page, 'Send').isDisabled())
  await sees(page, 'Listening. Press again to stop.')
  await shoot(page, 'dictate-listening')
  await until(async () => await inside(page).locator('#dictating meter').evaluate((element: HTMLMeterElement) => element.value) > 0.1, 'the sound is seen')
  assert.ok(await page.frames().at(-1)!.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button(page, 'Stop dictating').tap()
  await holds(page, /^before dutch \d+ ms, no microphone, transcribing… after$/)
  assert.ok(await button(page, 'Send').isEnabled())
  assert.ok(await inside(page).locator('#dictating').isHidden())
  assert.ok(!existsSync(join(home.userHome, 'parts')))
  assert.deepEqual(problems, [])
})
test('another conversation while speaking: it stops, and the words go to the first', async (t) => {
  const { page } = await begin(t)
  await box(page).fill('one')
  await button(page, 'Send').click()
  await sees(page, 'you said one')
  await box(page).fill('draft')
  await button(page, 'Dictate').click()
  await sees(page, /^Listening/)
  await page.waitForTimeout(500)
  await inside(page).locator('#new').click()
  await sees(page, /Writing down what you said in the other conversation/)
  await until(() => inside(page).locator('#dictating').isHidden(), 'it is done', 9000)
  assert.equal(await box(page).inputValue(), '')
  await inside(page).locator('.tab').first().click()
  await holds(page, /^draft english \d+ ms/)
})
test('another language halfway: what was said stays, and it goes on in that one, also next time', async (t) => {
  const { page } = await begin(t)
  await button(page, 'Dictate').click()
  await sees(page, /^Listening/)
  await page.waitForTimeout(400)
  await inside(page).getByLabel('Language you speak').selectOption('dutch')
  await holds(page, /^english \d+ ms/)
  await sees(page, /^Listening/)
  await page.waitForTimeout(400)
  await button(page, 'Stop dictating').click()
  await holds(page, /^english .* dutch \d+ ms/)
  await page.reload()
  await sees(page, 'What can Claude do for you?')
  await button(page, 'Dictate').click()
  assert.equal(await inside(page).getByLabel('Language you speak').inputValue(), 'dutch')
})
test('without permission it says where to give that', async (t) => {
  const { page } = await begin(t, { allowed: false })
  // The stand-in for the question of the browser always says yes, so here it is the browser's own answer that is made.
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError') } })
  await button(page, 'Dictate').click()
  await sees(page, /may not use the microphone\. Allow it in the browser/)
  await shoot(page, 'dictate-refused')
  await button(page, 'Close').click()
  assert.ok(await inside(page).locator('#dictating').isHidden())
})
test('it says that it listens only once there is a microphone', async (t) => {
  const { page, home } = await begin(t)
  await page.evaluate(() => {
    const own = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (wanted) => { await new Promise((go) => Object.assign(window, { go })); return own(wanted) }
  })
  await button(page, 'Dictate').click()
  await until(() => home.starts().length, 'Claude starts')
  await page.waitForTimeout(3000)
  await sees(page, 'Asking for your microphone…')
  await page.evaluate(() => (window as any).go())
  await sees(page, /^Listening/)
})
test('to the devices or away: the microphone is off at once', async (t) => {
  const { page } = await begin(t)
  await page.evaluate(() => {
    const own = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (wanted) => Object.assign(window, { heard: await own(wanted) }).heard
  })
  await button(page, 'Dictate').click()
  await sees(page, /^Listening/)
  await press(page, 'Devices and signing out')
  await until(() => page.evaluate(() => (window as any).heard.getTracks().every((track: MediaStreamTrack) => track.readyState === 'ended')), 'the microphone is off')
})
test('the question about the folder, and the programs that are missing', async (t) => {
  const { page, home } = await begin(t)
  writeFileSync(join(home.userHome, 'asks-trust'), '')
  mkdirSync(join(home.folder, '.git'))
  await button(page, 'Dictate').click()
  await sees(page, /asks once whether it may trust the folder .*data\. Answer yes only if you know/)
  await shoot(page, 'dictate-trust')
  await button(page, 'Yes, I trust it').click()
  await sees(page, /^Listening/)
  const without = await begin(t, { env: { PATH: `${FAKE_CLAUDE}:/nowhere` } })
  await button(without.page, 'Dictate').click()
  await sees(without.page, /needs PulseAudio and arecord/)
  await shoot(without.page, 'dictate-programs')
  await button(without.page, 'Get them').click()
  await sees(without.page, /only get the sound programs by itself on Debian and Ubuntu/)
})
test('a frame can not ask for the microphone itself', async (t) => {
  const { page } = await begin(t)
  const why = await page.frames().at(-1)!.evaluate(() => navigator.mediaDevices ? navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'given', (error) => error.name) : 'none')
  assert.match(why, /none|SecurityError|NotAllowedError/)
})
})
