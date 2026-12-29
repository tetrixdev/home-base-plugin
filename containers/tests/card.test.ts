// @ts-nocheck
/**
 * Our panel as a card in home base, at the size of a phone, and the window that approves. Pretended: Claude (the stand-in of
 * home base's own tests, which here has our real tools) and the containers (demo.py). SHOTS=FOLDER keeps pictures.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { addAuthenticator, linkOf, person, press, shoot } from '../../tests/browser-helpers.ts'
import { start, tempFolder, until } from '../../tests/helpers.ts'
import { localhostPort } from '../../src/listen.ts'

const DEMO = fileURLToPath(new URL('demo.py', import.meta.url))
const inside = (page) => page.frameLocator('iframe')
const button = (page, name) => inside(page).getByRole('button', { name, exact: true })
const card = (page) => inside(page).frameLocator('iframe.card')
const step = (what) => console.log(`PASS  ${what}`)

test('the panel as a card', { timeout: 100_000 }, async (t) => {
  const place = tempFolder(t), free = await localhostPort(0), APPROVE = `http://localhost:${free.port}`
  await free.close()
  const home = await start(t, { chat: true, place, env: { HBC_DEMO: DEMO } })
  const { page, context, devtools, device, problems } = await person(t, { hasTouch: true, isMobile: true })
  const demo = spawn('python3', [DEMO], { env: { ...process.env, CACHE: join(homedir(), '.cache/hbc-test'), HOME: home.userHome, HOME_BASE_DATA: home.folder, PORT: String(free.port), MAKING: '2' }, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => demo.kill())
  await new Promise((yes) => createInterface(demo.stdout).once('line', yes))
  /** Presses in the card, then "Open" in home base's own question about the address. Gives the window, on a device with home base's own passkey. */
  let count = 100
  const opens = async (name) => {
    let go
    const held = new Promise((yes) => { go = yes })
    await context.route(`${APPROVE}/page.js`, async (route) => { await held; await route.continue() })
    await card(page).getByRole('button', { name, exact: true }).click()
    await page.locator('dialog').getByText(`${APPROVE}/#`).waitFor()
    await shoot(page, `card-open-${count}`)
    const [window_] = await Promise.all([context.waitForEvent('page'), page.locator('dialog').getByRole('button', { name: 'Open', exact: true }).click()])
    window_.on('pageerror', (error) => problems.push(String(error)))
    const theirs = await context.newCDPSession(window_)
    await theirs.send('WebAuthn.enable')
    const { credentials: [credential] } = await devtools.send('WebAuthn.getCredentials', { authenticatorId: device })
    await theirs.send('WebAuthn.addCredential', { authenticatorId: await addAuthenticator(theirs, 'internal'), credential: { ...credential, signCount: count += 100 } })
    go()
    await context.unrouteAll({ behavior: 'wait' })
    return window_
  }

  await page.goto(linkOf(home))
  await press(page, 'Set up my passkey')
  await inside(page).getByText('What can Claude do for you?').first().waitFor()
  const say = async (text) => { await inside(page).getByLabel('Message for Claude').fill(text); await button(page, 'Send').click() }
  const show = async (text) => {
    const before = await button(page, 'Show what hbc made of it').count()
    await say(text)
    await until(async () => await button(page, 'Show what hbc made of it').count() > before)
    await button(page, 'Show what hbc made of it').last().click()
  }
  await say('hello')
  await inside(page).getByText('you said hello').first().waitFor()
  await button(page, 'Conversations').click()
  await button(page, 'Outside tools').click()
  await inside(page).getByLabel('May show cards').click()
  await until(() => inside(page).getByLabel('May show cards').isChecked())
  await button(page, 'Close').click()
  step('home base knows our tools as ones with cards')

  await show('people')
  await card(page).getByText('Nobody yet.').waitFor()
  await page.waitForTimeout(700)
  await card(page).getByRole('button', { name: 'Look again' }).click()
  await card(page).getByText('Nobody yet.').waitFor()
  await shoot(page, 'card-nobody')
  await inside(page).getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  step('the list shows, and its button works')

  await show('add Zoë')
  await card(page).getByText('Add “Zoë”').waitFor()
  await shoot(page, 'card-add')
  // It asks by itself how the request goes, without a press.
  await page.waitForTimeout(5000)
  assert.equal(await card(page).locator('.wrong').count(), 0)
  const approving = await opens('Look and approve')
  await approving.getByText('Name asked for by Claude').waitFor()
  const closed = approving.waitForEvent('close', { timeout: 8000 })
  await press(approving, 'Yes, add')
  await closed
  step('approved with the passkey of home base itself, in the window, which closes itself')
  await card(page).getByText('The container is being made').or(card(page).getByText('Ready.')).waitFor({ timeout: 8000 })
  await card(page).getByText('Ready.').waitFor({ timeout: 25_000 })
  await shoot(page, 'card-ready')
  step('the card follows it by itself until it is ready')
  await card(page).getByRole('button', { name: 'First link' }).click()
  const linked = await opens('Show the link')
  await press(linked, 'Show the link')
  await linked.getByText('#setup=').waitFor()
  await linked.close()
  assert.ok(!(await inside(page).locator('body').innerText()).includes('#setup='))
  step('the first link is in the window, not in the chat')
  await inside(page).getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

  await show('people')
  await card(page).getByText('Zoë').waitFor()
  await page.waitForTimeout(700)
  await card(page).getByRole('button', { name: 'Restart' }).click()
  // Twice within 5 minutes is refused by the helper: so the first one did arrive, and its words reach the card.
  await until(() => card(page).getByRole('button', { name: 'Restart' }).isEnabled())
  assert.equal(await card(page).locator('.wrong').count(), 0)
  await page.waitForTimeout(700)
  await card(page).getByRole('button', { name: 'Restart' }).click()
  const refusal = card(page).getByText('5 minutes')
  await refusal.waitFor()
  // Really in sight: the window grows along with what the panel says.
  await until(async () => {
    const [words, around] = await Promise.all([refusal.boundingBox(), inside(page).locator('iframe.card').boundingBox()])
    return words && around && words.y + words.height <= around.y + around.height + 1
  })
  await shoot(page, 'card-people')
  step('restart works, and a refusal is shown')
  await page.waitForTimeout(700)
  await card(page).getByRole('button', { name: 'Remove' }).click()
  await card(page).getByText('Remove “Zoë”').waitFor()
  await card(page).getByRole('button', { name: 'Look and approve' }).waitFor()
  step('remove only asks, and waits for the passkey')
  assert.deepEqual(problems, [])
  step('no errors, and nothing that the rules of the page refused')
})
