/** What is typed belongs to the conversation that was opened last, whatever the connection does meanwhile. */
import assert from 'node:assert/strict'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import type { Page } from 'playwright-core'
import { linkOf, person, press } from './browser-helpers.ts'
import { start, until } from './helpers.ts'

const inside = (page: Page) => page.frameLocator('iframe')
const button = (page: Page, name: string) => inside(page).getByRole('button', { name, exact: true })
const box = (page: Page) => inside(page).getByLabel('Message for Claude')
const tab = (page: Page, name: string) => inside(page).locator('#tabs .tab').filter({ hasText: name }).first()
const files = (page: Page) => inside(page).locator('.attached span.soft')
const messages = (page: Page) => inside(page).locator('.user')
const send = async (page: Page, text: string) => { await box(page).fill(text); await button(page, 'Send').click() }
/** The box, once nothing is under way any more. */
const holds = (page: Page, text: string) => until(async () => await box(page).inputValue() === text && await box(page).isEditable(), `“${text}” in the box`)
/** Sends it, and goes to that tab before anything can come back, however slow this computer is. */
async function sendAndGo(page: Page, net: { free: Promise<void> }, text: string, to: string) {
  let go = () => {}
  net.free = new Promise((then) => { go = then })
  try {
    await send(page, text)
    await tab(page, to).click()
  } finally { go() }
}
/** On a page with these conversations, over a connection that can be made slow, and cut. */
async function begin(t: TestContext, ...names: string[]) {
  const home = await start(t, { chat: true })
  const { page } = await person(t, { viewport: { width: 1000, height: 700 } })
  const net = { slow: () => 0, free: Promise.resolve(), dead: false, cut: () => {} }
  await page.routeWebSocket(/\/live\//, (ws) => {
    if (net.dead) return void ws.close()
    const server = ws.connectToServer()
    let over = false
    net.cut = () => { over = true; void ws.close({ code: 1001 }).catch(() => {}); void server.close().catch(() => {}) }
    // Late, in the same order, and what is on its way when it is cut is lost.
    const late = (pass: (message: string | Buffer) => void) => {
      let chain = Promise.resolve()
      return (message: string | Buffer) => {
        const at = Date.now() + net.slow()
        chain = chain.then(async () => {
          const wait = at - Date.now()
          if (wait > 0) await new Promise((then) => setTimeout(then, wait))
          await net.free
          if (!over) try { pass(message) } catch { /* closed meanwhile */ }
        })
      }
    }
    ws.onMessage(late((message) => server.send(message)))
    server.onMessage(late((message) => ws.send(message)))
  })
  await page.goto(linkOf(home))
  await press(page, 'Set up my passkey')
  for (const name of names) {
    await button(page, 'New conversation').click()
    await inside(page).getByText('What can Claude do for you?').waitFor()
    await send(page, name)
    // 'hang' is never answered, so that what comes after it waits and can be changed.
    await inside(page).getByText(name === 'hang' ? 'Claude is' : `you said ${name}`).first().waitFor()
  }
  return { home, page, net }
}

/** Another page of the same person, that deletes a conversation. */
async function otherPage(page: Page) {
  const other = await page.context().newPage()
  await other.goto(page.url())
  await inside(other).locator('#tabs .tab').nth(1).waitFor()
  return async (name: string) => {
    await button(other, `Close ${name}`).click()
    await inside(other).locator('#closed').click()
    await button(other, `Delete ${name}`).click()
    await button(other, 'Delete').click()
    await until(async () => await inside(other).getByRole('dialog').count() === 0 && await tab(other, name).count() === 0, `${name} is gone`)
  }
}

describe('whose text it is', { concurrency: 5 }, () => {
  test('sent, away before it is known to have arrived, and back: the box is empty and free', async (t) => {
    const { page, net } = await begin(t, 'aaa', 'bbb')
    net.slow = () => 300
    await send(page, 'sent in bbb')
    await tab(page, 'aaa').click()
    await page.waitForTimeout(1000)
    await tab(page, 'bbb').click()
    await inside(page).getByText('you said sent in bbb').waitFor()
    await holds(page, '')

    await button(page, 'New conversation').click()
    await send(page, 'begins here')
    await tab(page, 'aaa').click()
    await box(page).fill('for aaa')
    await tab(page, 'begins here').waitFor()
    await button(page, 'New conversation').click()
    await holds(page, '')
    await tab(page, 'begins here').click()
    await inside(page).getByText('you said begins here').waitFor()
    await holds(page, '')
    await tab(page, 'aaa').click()
    await holds(page, 'for aaa')
  })

  test('refused while another is shown: back where it was typed, with its file', async (t) => {
    const { home, page, net } = await begin(t, 'aaa', 'bbb')
    const attach = () => inside(page).locator('#say input[multiple]').setInputFiles([{ name: 'list.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }])
    const lose = () => { const folder = join(home.folder, 'files', home.owner.id); for (const name of readdirSync(folder)) rmSync(join(folder, name), { recursive: true }) }
    await attach()
    await files(page).waitFor()
    lose()
    net.slow = () => 300
    await sendAndGo(page, net, 'with a list', 'aaa')
    await inside(page).getByText('in another conversation was not sent').waitFor()
    await holds(page, '')
    assert.equal(await files(page).count(), 0)
    await tab(page, 'bbb').click()
    await holds(page, 'with a list')
    assert.equal(await files(page).count(), 1)

    // One that never began has no tab, so it waits under "New conversation".
    await button(page, 'New conversation').click()
    await attach()
    await files(page).waitFor()
    lose()
    await sendAndGo(page, net, 'never began', 'aaa')
    await inside(page).getByText('in another conversation was not sent').waitFor()
    await holds(page, '')
    await button(page, 'New conversation').click()
    await holds(page, 'never began')
    assert.equal(await files(page).count(), 1)
  })

  test('taken back, and away at once: it is in the box of its own conversation, with its file', async (t) => {
    const { page, net } = await begin(t, 'aaa', 'bbb')
    await send(page, 'hang')
    await inside(page).locator('.user', { hasText: 'hang' }).waitFor()
    await inside(page).locator('#say input[multiple]').setInputFiles([{ name: 'list.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }])
    await files(page).waitFor()
    await send(page, 'secret for bbb')
    net.slow = () => 300
    await button(page, 'Change').click()
    await tab(page, 'aaa').click()
    await inside(page).getByText('you said aaa').waitFor()
    await page.waitForTimeout(500)
    await holds(page, '')
    assert.equal(await files(page).count(), 0)
    await tab(page, 'bbb').click()
    await holds(page, 'secret for bbb')
    assert.equal(await files(page).count(), 1)
  })

  test('two tabs after each other, and typing before either is there', async (t) => {
    const { page, net } = await begin(t, 'aaa', 'bbb', 'ccc')
    net.slow = () => 450
    await tab(page, 'aaa').click()
    await page.waitForTimeout(500)
    await tab(page, 'bbb').click()
    await box(page).focus()
    await page.keyboard.type('for bbb only: delete the list', { delay: 30 })
    await page.keyboard.press('Enter')
    await inside(page).getByText('you said for bbb only: delete the list').waitFor()
    await holds(page, '')
    await tab(page, 'aaa').click()
    await inside(page).getByText('you said aaa').waitFor()
    assert.equal(await messages(page).count(), 1)
    await holds(page, '')
  })

  test('the connection goes while another opens: that one opens when it is back', async (t) => {
    const { page, net } = await begin(t, 'aaa', 'bbb')
    net.slow = () => 700
    await tab(page, 'aaa').click()
    await box(page).focus()
    await page.keyboard.type('for aaa: ')
    net.dead = true
    net.cut()
    await inside(page).getByText('No connection with home base').waitFor()
    await page.keyboard.type('remove all')
    await holds(page, 'for aaa: remove all')
    await inside(page).getByText('Opens when the connection is back.').waitFor()
    net.slow = () => 0
    net.dead = false
    await inside(page).getByText('you said aaa').waitFor({ timeout: 8000 })
    await holds(page, 'for aaa: remove all')
    await page.keyboard.press('Enter')
    await inside(page).getByText('you said for aaa: remove all').waitFor()
    await tab(page, 'bbb').click()
    await inside(page).getByText('you said bbb').waitFor()
    assert.equal(await messages(page).count(), 1)
    await holds(page, '')
  })

  test('deleted on another device: what was typed stays, and nothing else opens by itself', async (t) => {
    const { page, net } = await begin(t, 'aaa', 'bbb')
    const remove = await otherPage(page)
    net.slow = () => 700
    await tab(page, 'aaa').click()
    await box(page).fill('still for aaa')
    await remove('aaa')
    await inside(page).getByText('This conversation is not there any more').waitFor()
    // It stands in "New conversation" now.
    await holds(page, 'still for aaa')

    // The same for one that stood open here: it was in the archive, where there is no box.
    await tab(page, 'bbb').click()
    await inside(page).getByText('you said bbb').waitFor()
    await box(page).fill('still for bbb')
    await remove('bbb')
    await inside(page).getByText('This conversation is not there any more').waitFor()
    // Before what was there already.
    await holds(page, 'still for bbb\nstill for aaa')
    assert.ok(await box(page).isVisible())
    await button(page, 'Send').click()
    await inside(page).getByText(/you said still for bbb\s+still for aaa/).waitFor()
  })

  // Typed, or sent and still on its way, in the conversation that goes; shown, not shown, or without a connection.
  for (const how of ['typed', 'typed, and away', 'typed, without a connection', 'sent', 'sent, and away'] as const) test(`deleted on another device (${how}): its text stands once in a new conversation, before what is there, or waits there`, async (t) => {
    const { page, net } = await begin(t, 'aaa', 'bbb')
    const remove = await otherPage(page)
    await button(page, 'New conversation').click()
    await box(page).fill('was here')
    await tab(page, 'aaa').click()
    await inside(page).getByText('you said aaa').waitFor()
    let go = () => {}
    if (how.startsWith('sent')) {
      net.free = new Promise((then) => { go = then })
      await send(page, 'mine')
    } else await box(page).fill('mine')
    if (how.endsWith('away')) {
      await tab(page, 'bbb').click()
      if (how.startsWith('typed')) await inside(page).getByText('you said bbb').waitFor()
    }
    if (how.endsWith('connection')) {
      net.dead = true
      net.cut()
      await inside(page).getByText('No connection with home base').waitFor()
    }
    await remove('aaa')
    net.dead = false
    go()
    // It can come back, and what was typed there waits with it.
    if (how === 'typed, and away') {
      await tab(page, 'aaa').waitFor({ state: 'detached' })
      await holds(page, '')
      assert.equal(await tab(page, 'bbb').getAttribute('aria-current'), 'page', 'nothing else opens by itself')
      await button(page, 'New conversation').click()
      await holds(page, 'was here')
      await button(page, 'Groups of conversations').click()
      await button(page, 'Recently deleted').click()
      await button(page, 'Restore').click()
      await inside(page).getByText('you said aaa').waitFor()
      await holds(page, 'mine')
      return
    }
    await inside(page).getByText('it was deleted elsewhere').waitFor({ timeout: 10_000 })
    if (how.endsWith('away')) {
      await holds(page, '')
      assert.equal(await tab(page, 'bbb').getAttribute('aria-current'), 'page', 'nothing else opens by itself')
      await button(page, 'New conversation').click()
    }
    await holds(page, 'mine\nwas here')
    await until(async () => await messages(page).count() === 0, 'nothing went by itself')
    assert.equal(await tab(page, 'aaa').count(), 0)
  })

  test('two windows that begin with the same draft: what each sends arrives', async (t) => {
    const { page } = await begin(t, 'aaa')
    await box(page).fill('hello')
    await until(() => page.evaluate(() => localStorage.getItem('drafts')?.includes('hello')))
    const other = await page.context().newPage()
    await other.goto(page.url())
    await holds(other, 'hello')
    await button(page, 'Send').click()
    await inside(page).getByText('you said hello').waitFor()
    await send(other, 'hello and a second thing')
    await inside(page).getByText('you said hello and a second thing').waitFor()
    await holds(other, '')
    assert.equal(await messages(page).count(), 3)
  })

  for (const seed of process.env.SEED ? process.env.SEED.split(',').map(Number) : [1, 2]) test(`anything in any order (${seed}): each piece where it was typed, once`, async (t) => {
    const { page, net } = await begin(t, 'aaa', 'bbb', 'hang')
    let state = seed
    const chance = () => { state = (state * 1103515245 + 12345) % 2 ** 31; return state / 2 ** 31 }
    const names = ['aaa', 'bbb', 'hang']
    net.slow = () => chance() * 400
    // A press on the tab that is open gives its menu.
    const go = async (name: string) => {
      if (name === 'new') await button(page, 'New conversation').click()
      else if (await tab(page, name).getAttribute('aria-current') !== 'page') await tab(page, name).click()
    }
    const owners = new Map<string, string>()
    const done: string[] = []
    // A new one is named after its first piece; until it is sent it is 'new'.
    let owner = 'hang'
    let last = 0
    for (let i = 0; i < 45 || (owners.size <= 10 && i < 200); i++) {
      const what = chance()
      if (what < .3) {
        owner = [...names, 'new'][Math.floor(chance() * (names.length + 1))]!
        done.push(`to ${owner}`)
        await go(owner)
      } else if (what < .7) {
        const piece = `p${seed}x${++last}y`
        await box(page).focus()
        await page.keyboard.press('End')
        await page.keyboard.insertText(`${piece} `)
        // Nothing can be typed while it is being sent.
        if (!(await box(page).inputValue()).includes(piece)) { done.push('locked'); continue }
        done.push(`${piece} for ${owner}`)
        owners.set(piece, owner)
      } else if (what < .85) {
        if (owner === 'new') {
          // Not again: its tab is named after what is in it, and that is not here at once.
          if (names.length > 3 || !await button(page, 'Send').isEnabled()) continue
          const first = (await box(page).inputValue()).trim().split(' ')[0]!
          for (const [piece, of] of owners) if (of === 'new') owners.set(piece, first)
          await button(page, 'Send').click()
          names.push(owner = first)
          await tab(page, first).waitFor({ timeout: 8000 })
          done.push(`began ${first}`)
        } else { await page.keyboard.press('Enter'); done.push(`Enter in ${owner}`) }
      } else if (what < .95) {
        const change = inside(page).locator('.user').getByRole('button', { name: 'Change' }).last()
        if (await change.count()) await change.click({ timeout: 150 }).then(() => done.push(`Change in ${owner}`), () => {})
      } else { net.cut(); done.push('cut') }
      await page.waitForTimeout(chance() * 150)
    }
    net.slow = () => 0
    await page.waitForTimeout(500)
    await until(() => inside(page).locator('#offline').isHidden(), 'the connection')
    await page.waitForTimeout(1200)
    const at = new Map<string, string[]>()
    for (const name of [...names, 'new']) {
      await go(name)
      await inside(page).getByText(name === 'new' ? 'What can Claude do for you?' : name === 'hang' ? 'hang' : `you said ${name}`).first().waitFor()
      await until(() => box(page).isEditable())
      const all = [await box(page).inputValue(), ...await messages(page).allInnerTexts()].join('\n')
      for (const piece of all.match(/p\d+x\d+y/g) ?? []) at.set(piece, [...at.get(piece) ?? [], name])
    }
    assert.deepEqual(Object.fromEntries(at), Object.fromEntries([...owners].map(([piece, name]) => [piece, [name]]).sort()), done.join(', '))
    assert.ok(owners.size > 4)
  })
})
