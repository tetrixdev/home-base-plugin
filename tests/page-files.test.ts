/** The files of the pages: kept by the browser, small on the way, and never of two versions at once. */
import assert from 'node:assert/strict'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, test, type TestContext } from 'node:test'
import { brotliDecompressSync } from 'node:zlib'
import type { Section } from '../src/app.ts'
import { linkOf, person, press } from './browser-helpers.ts'
import { Browser, frameOf, setUpHome, start, tempFolder, until } from './helpers.ts'

/** The next version: its chat page has another title, and another script. */
function next(t: TestContext) {
  const folder = join(tempFolder(t), 'chat')
  cpSync(fileURLToPath(new URL('../web/chat', import.meta.url)), folder, { recursive: true })
  const at = (name: string) => join(folder, name)
  writeFileSync(at('index.html'), readFileSync(at('index.html'), 'utf8').replace('<title>Claude<', '<title>Next<'))
  writeFileSync(at('script.js'), `${readFileSync(at('script.js'), 'utf8')}\ndocument.documentElement.dataset.next = 'yes'`)
  return (all: Section[]) => all.map((one) => one.id === 'chat' ? { ...one, frame: pathToFileURL(`${folder}/`) } : one)
}

describe('the files of the pages', { concurrency: 4 }, () => {
test('kept for good under the address of their version; the first page and every answer are not kept', async (t) => {
  const { browser } = await setUpHome(t, { chat: true })
  const chat = await frameOf(browser, 'chat')
  const at = chat.replace('frames/chat/', '')
  const page = (await browser.get('/')).bytes.toString()
  assert.ok([...page.matchAll(/(?:src|href)="([^"]+)"/g)].every(([, path]) => path!.startsWith(at)), page)
  for (const path of [chat, `${chat}all.js`, `${chat}all.css`, `${at}app.js`, `${at}style.css`, `${at}voice.js`, `${at}sound.js`, `${at}qr.js`, `${at}frames/locked.html`]) {
    const { status, headers, bytes } = await browser.get(path)
    assert.equal(status, 200, path)
    assert.equal(headers['cache-control'], 'public, max-age=31536000, immutable', path)
    assert.equal(headers['x-content-type-options'], 'nosniff')
    const small = await browser.get(path, { 'Accept-Encoding': 'gzip, br' })
    assert.equal(small.headers['content-encoding'], 'br')
    assert.equal(small.headers.vary, 'Accept-Encoding')
    assert.ok(small.bytes.length === Number(small.headers['content-length']))
    assert.deepEqual(small.headers['content-security-policy'], headers['content-security-policy'])
    assert.ok(brotliDecompressSync(small.bytes).equals(bytes), path)
  }
  for (const path of ['/', '/api/state', '/api/me', '/api/nothing', '/v/x/', `${at}nothing.js`, `${at}../app.js`, '/app.js', '/frames/chat/', '/v/other/frames/chat/'])
    assert.equal((await browser.get(path)).headers['cache-control'], 'no-store', path)
  for (const path of ['/v/x/', `${at}nothing.js`, '/app.js', '/frames/chat/', '/v/other/style.css', '/v/other/', `${at}index.html`])
    assert.equal((await browser.get(path)).status, 404, path)
  assert.equal((await browser.post('/api/sections/chat/ticket')).headers['cache-control'], 'no-store')
})
test('the version follows from what is in the files, headers included', async (t) => {
  const frame = async (options: Parameters<typeof start>[1]) => frameOf(new Browser(await start(t, options)), 'chat')
  const port = async (change?: (all: Section[]) => Section[]) => {
    const home = await start(t, { chat: true, origin: 'https://home.example.org', ...(change && { change }) })
    return frameOf(new Browser(home), 'chat')
  }
  assert.equal(await port(), await port())
  assert.notEqual(await port(), await port(next(t)))
  assert.notEqual(await port(), await frame({ chat: true, origin: 'https://other.example.org' }))
})
const open = async (t: TestContext) => {
  const home = await start(t, { chat: true })
  const one = await person(t)
  await one.page.goto(linkOf(home))
  await press(one.page, 'Set up my passkey')
  await one.page.frameLocator('iframe').getByText('What can Claude do for you?').waitFor()
  const update = async () => {
    await home.stop()
    return start(t, { chat: true, place: home.place, port: home.port, change: next(t) })
  }
  return { home, ...one, update }
}
const isNew = (page: any, when = '') => until(() => page.frames().at(-1).evaluate(() => document.title === 'Next' && document.documentElement.dataset.next === 'yes').catch(() => false), `the next version ${when}`, 10_000)
/** Every file the page shows now is of one version. */
const versions = (page: any) => Promise.all(page.frames().map((one: any) => one.evaluate(() =>
  [location.href, ...performance.getEntriesByType('resource').map(({ name }) => name)].flatMap((url) => /\/v\/[\w-]+\//.exec(url) ?? []))))
  .then((all) => new Set(all.flat()).size)

test('an open page goes to the new version by itself, with what was being typed', async (t) => {
  const { page, update, problems } = await open(t)
  await page.frameLocator('iframe').getByLabel('Message for Claude').fill('half a thought')
  await page.waitForFunction(() => localStorage.getItem('drafts')?.includes('half a thought'))
  await update()
  await isNew(page)
  assert.equal(await versions(page), 1)
  await until(async () => await page.frameLocator('iframe').getByLabel('Message for Claude').inputValue() === 'half a thought')
  assert.deepEqual(problems, [])
})
test('an update while the page loads: it begins again, and no file of before stays', async (t) => {
  for (const at of ['/voice.js', '/app.js', '/api/me', '/frames/chat/', '/frames/chat/all.js']) {
    const { page, context, update } = await open(t)
    let once: Promise<unknown> | undefined
    // Nothing of before is left in this browser.
    await (await context.newCDPSession(page)).send('Network.clearBrowserCache')
    await context.route((url) => url.pathname.endsWith(at), async (route) => {
      await (once ??= update())
      await route.continue()
    })
    await page.reload({ waitUntil: 'commit' })
    await isNew(page, at)
    assert.equal(await versions(page), 1, at)
  }
})
test('a second load asks for the first page and the answers only', async (t) => {
  const { page } = await open(t)
  await page.reload()
  await page.frameLocator('iframe').getByText('What can Claude do for you?').waitFor()
  const sizes = await page.evaluate(() => (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(({ name }) => name.includes('/v/')).map(({ name, transferSize }) => `${name} ${transferSize}`))
  assert.ok(sizes.length >= 6 && sizes.filter((one) => !one.includes('/frames/')).every((one) => one.endsWith(' 0')), sizes.join('\n'))
})
})
