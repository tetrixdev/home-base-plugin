/** Reading a conversation: when it was said, copying, quoting, colours in code, and going back. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test, type TestContext } from 'node:test'
import type { BrowserContextOptions, Page } from 'playwright-core'
import { linkOf, person, press, shoot } from './browser-helpers.ts'
import { start, until } from './helpers.ts'

const TOUCH = { hasTouch: true, isMobile: true }
const inside = (page: Page) => page.frameLocator('iframe')
const button = (page: Page, name: string) => inside(page).getByRole('button', { name, exact: true })
const box = (page: Page) => inside(page).getByLabel('Message for Claude')
const sees = (page: Page, text: string | RegExp) => inside(page).getByText(text).first().waitFor()
const frame = (page: Page) => page.frames().at(-1)!
async function say(page: Page, text: string) {
  await box(page).fill(text)
  await button(page, 'Send').click()
  await sees(page, `you said ${text}`)
}
async function begin(t: TestContext, options: BrowserContextOptions) {
  const home = await start(t, { chat: true })
  const one = await person(t, options)
  await one.page.goto(linkOf(home))
  await press(one.page, 'Set up my passkey')
  await sees(one.page, 'What can Claude do for you?')
  return { home, ...one }
}
/** Home base stops, its record is changed, and it goes on. */
async function changed(t: TestContext, { home, page }: Awaited<ReturnType<typeof begin>>, change: (db: DatabaseSync) => void) {
  await until(() => inside(page).locator('#doing').isHidden())
  await home.stop()
  const db = new DatabaseSync(join(home.folder, 'chat.sqlite'))
  change(db)
  db.close()
  const again = await start(t, { chat: true, place: home.place })
  await page.goto(again.site.origin)
  await press(page, 'Sign in with a passkey')
}

describe('reading', { concurrency: 4 }, () => {
test('a time and copy under each message, and a line for each day', async (t) => {
  const all = await begin(t, TOUCH)
  const { page, problems } = all
  for (const text of ['one', 'two', 'three']) await say(page, text)
  await sees(page, 'Today')
  assert.equal(await inside(page).locator('.day').count(), 1)
  await inside(page).locator('.user .foot button').last().tap()
  await page.getByRole('dialog').getByLabel('Text on the screen').waitFor()
  assert.equal(await page.getByLabel('Text on the screen').inputValue(), 'three')
  await press(page, 'Close')
  const now = new Date()
  const at = [undefined, new Date(2024, 4, 3, 9, 5), new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12)]
  await changed(t, all, (db) => {
    const rows = db.prepare('SELECT id, content FROM items ORDER BY place').all() as any[]
    assert.equal(rows.length, 6)
    rows.forEach(({ id, content }, i) => db.prepare('UPDATE items SET content = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(content), at: at[i >> 1]?.getTime() }), id))
  })
  await sees(page, 'you said three')
  assert.deepEqual(await inside(page).locator('#items > *').evaluateAll((rows) => rows.map((row) => row.className === 'day soft' ? row.textContent!.replace(',', '') : row.querySelector('time') ? 'time' : 'none')),
    ['none', 'none', 'Friday 3 May 2024', 'time', 'time', 'Yesterday', 'time', 'time'])
  await say(page, 'four')
  await sees(page, 'Today')
  await shoot(page, 'chat-times')
  assert.deepEqual(problems, [])
})

test('what came before comes by itself, and nothing moves for who reads', async (t) => {
  const all = await begin(t, {})
  const { page } = all
  await say(page, 'one')
  await changed(t, all, (db) => {
    const row = db.prepare("SELECT * FROM items WHERE content LIKE '%you said%'").get() as any
    db.prepare('UPDATE items SET place = place + 100000').run()
    for (let n = 0; n < 400; n++) db.prepare('INSERT INTO items (conversation_id, key, place, seq, going, content) VALUES (?, ?, ?, 1, 0, ?)').run(row.conversation_id, `old ${n}`, n + 1, JSON.stringify({ kind: 'claude', text: `old answer ${n}`, state: 'done' }))
  })
  await sees(page, 'you said one')
  assert.equal(await inside(page).getByText(/^old answer/).count(), 148)
  await inside(page).locator('#scroll').hover()
  // Watches one message that is in sight, over each picture that the browser draws.
  await frame(page).evaluate(() => {
    const scroll = document.getElementById('scroll')!
    let last: { element: Element; top: number; scrolled: number } | null = null
    Object.assign(window, { jumps: [] })
    const look = () => {
      const element = last?.element.isConnected && last.element.getBoundingClientRect().top < innerHeight - 150 ? last.element : [...document.querySelectorAll('.claude')].find((each) => each.getBoundingClientRect().top > 150)!
      const { top } = element.getBoundingClientRect()
      // Up by the wheel is what the person does; more than that, or down, is not.
      if (last?.element === element && (top < last.top - 1 || top > last.top + 700)) (window as any).jumps.push([element.textContent, last.top, top])
      last = { element, top, scrolled: scroll.scrollTop }
      requestAnimationFrame(look)
    }
    look()
  })
  await until(async () => { await page.mouse.wheel(0, -500); return await inside(page).getByText('old answer 0', { exact: true }).count() }, 'the first one', 15_000)
  assert.deepEqual(await frame(page).evaluate(() => (window as any).jumps), [])
  assert.ok(await button(page, 'Show earlier messages').isHidden())
  assert.equal(await inside(page).getByText(/^old answer/).count(), 400)
  await button(page, '↓ Latest').click()
  await sees(page, 'you said one')
})

test('a part that is selected can be quoted, on lines of its own', async (t) => {
  const { page } = await begin(t, TOUCH)
  await say(page, 'roses are red')
  // As a person does it: a script that selects also moves the cursor in the box.
  const select = () => inside(page).locator('.claude p').first().click({ clickCount: 3 })
  assert.ok(await button(page, 'Quote').isHidden())
  await select()
  await shoot(page, 'chat-quote')
  await button(page, 'Quote').tap()
  assert.equal(await box(page).inputValue(), '> you said roses are red, after nothing\n\n')
  await button(page, 'Quote').waitFor({ state: 'hidden' })
  await box(page).fill('')
  await box(page).pressSequentially('about this:')
  await select()
  await button(page, 'Quote').tap()
  assert.match(await box(page).inputValue(), /^about this:\s*\n\n> you said roses are red, after nothing\n\n$/)
  // Outside the conversation there is nothing to quote.
  await frame(page).evaluate(() => getSelection()!.selectAllChildren(document.getElementById('title')!))
  await button(page, 'Quote').waitFor({ state: 'hidden' })
})

test('colours in code: the text stays exactly the same, and it is quick', async (t) => {
  const { page } = await begin(t, {})
  const { wrong, slow, marked } = await frame(page).evaluate(() => {
    const { chatColours, markdown } = window as any
    const host = document.createElement('div')
    const paint = (text: string, language: string) => { host.replaceChildren(...chatColours(text, language)); return host.textContent }
    const bits = ['"', "'", '`', '\\', '/*', '*/', '//', '#', '--', '<!--', '-->', '"""', "'''", '<a href=', '>', '\n', ' ', 'return', 'x1', '0x1F', '+', '-', '@@', 'é', '\u{1f339}', '${', '}', '$']
    const wrong: string[] = []
    for (const language of ['js', 'python', 'sql', 'html', 'diff', 'constructor', 'nothing', 'C++', 'JSON']) for (let i = 0; i < 300; i++) {
      const text = Array.from({ length: 40 }, () => bits[Math.floor(Math.random() * bits.length)]).join('')
      if (paint(text, language) !== text) wrong.push(`${language}: ${text}`)
    }
    const slow: string[] = []
    for (const language of ['js', 'python', 'sql', 'html', 'diff']) for (const bit of [...bits, '"\\', "a'", '<a ', '/* ', '# "']) {
      const begin = performance.now()
      paint(bit.repeat(Math.floor(20_000 / bit.length)), language)
      if (performance.now() - begin > 300) slow.push(`${language} ${bit} ${performance.now() - begin}`)
    }
    host.replaceChildren(...markdown('```js\nconst a = "b" // c <b>\n```\n\n```\nplain const\n```', true, () => {}, () => {}))
    return { wrong, slow, marked: [...host.querySelectorAll('.in-code')].map((one) => `${one.className.slice(8)}: ${one.textContent}`) }
  })
  assert.deepEqual(wrong, [])
  assert.deepEqual(slow, [])
  assert.deepEqual(marked, ['word: const', 'text: "b"', 'said: // c <b>'])
})
})
