/** Files in the chat in a real browser: attaching, seeing them, and that nothing in a file runs. */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import type { BrowserContextOptions, Page } from 'playwright-core'
import { linkOf, person, press, shoot } from './browser-helpers.ts'
import { start, until, type Home } from './helpers.ts'
import { pdf } from './pdf.ts'

const inside = (page: Page) => page.frameLocator('iframe')
const button = (page: Page, name: string) => inside(page).getByRole('button', { name, exact: true })
const sees = (page: Page, text: string) => inside(page).getByText(text).first().waitFor()
const frame = (page: Page) => page.frames().find((one) => one.url().includes('/frames/chat/'))!
async function begin(t: TestContext, options: BrowserContextOptions = {}) {
  const home = await start(t, { chat: true })
  const one = await person(t, options)
  await one.page.goto(linkOf(home))
  await press(one.page, 'Set up my passkey')
  await sees(one.page, 'What can Claude do for you?')
  return { home, ...one }
}
const card = (page: Page, name: RegExp) => inside(page).locator('.file').filter({ hasText: name })
const attach = (page: Page, ...files: { name: string; mimeType: string; buffer: Buffer }[]) => inside(page).locator('#say input[multiple]').setInputFiles(files)
const words = (name: string, text: string, mimeType = 'text/plain') => ({ name, mimeType, buffer: Buffer.from(text) })
/** A picture as large as a camera makes. */
const picture = async (page: Page, name = 'cat.png', width = 3000, height = 1500) => ({ name, mimeType: 'image/png', buffer: Buffer.from(await page.evaluate(([width, height]) => {
  const canvas = Object.assign(document.createElement('canvas'), { width, height })
  const paint = canvas.getContext('2d')!
  paint.fillStyle = '#c33'
  paint.fillRect(0, 0, width! / 2, height!)
  return canvas.toDataURL('image/png').split(',')[1]!
}, [width, height]), 'base64') })
const kept = (home: Home) => { const at = join(home.folder, 'files', home.owner.id); return existsSync(at) ? readdirSync(at).length : 0 }
const parts = (home: Home) => readFileSync(join(home.userHome, 'parts'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
const shownWidth = (page: Page, where: string) => until(() => frame(page)?.evaluate((where) => document.querySelector<HTMLImageElement>(where)?.naturalWidth, where), `a picture in ${where}`)

describe('files in the chat, in a browser', { concurrency: 4 }, () => {
test('on a phone: attach a picture and a file, take one away, send, enlarge', async (t) => {
  const { page, problems, home } = await begin(t, { hasTouch: true, isMobile: true })
  await button(page, 'Attach a file or picture').tap()
  await shoot(page, 'files-choose')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Photos or files').tap()])
  assert.ok(chooser.isMultiple())
  await chooser.setFiles([await picture(page), words('notes.txt', 'remember the milk'), words('wrong.txt', 'no')])
  await until(async () => await button(page, 'Send').isEnabled(), 'all have arrived')
  assert.equal(kept(home), 3)
  await shoot(page, 'files-attached')
  await button(page, 'Remove wrong.txt').tap()
  await until(() => kept(home) === 2, 'it is gone on the server too')
  await inside(page).getByLabel('Message for Claude').fill('what is this')
  await button(page, 'Send').tap()
  await sees(page, 'you said what is this')
  assert.equal(await inside(page).locator('.attached').count(), 0)
  const [[image, about]] = parts(home)
  assert.equal(image.source.media_type, 'image/jpeg')
  assert.match(about.text, /cat\.png" .*\n.*notes\.txt"/)
  assert.doesNotMatch(about.text, /wrong/)
  assert.equal(await shownWidth(page, '.user .picture img'), 2000, 'the smaller copy')
  assert.ok(await frame(page).evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shoot(page, 'files-sent')
  await button(page, 'Picture cat.png').tap()
  await shownWidth(page, 'dialog img')
  await shoot(page, 'files-enlarged')
  await button(page, 'Close').tap()

  await card(page, /notes\.txt/).tap()
  await sees(page, 'remember the milk')
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download').tap()])
  assert.equal(download.suggestedFilename(), 'notes.txt')
  assert.equal(readFileSync(await download.path(), 'utf8'), 'remember the milk')
  await button(page, 'Close').tap()

  // After a reload they come from the server.
  await page.reload()
  assert.equal(await shownWidth(page, '.user .picture img'), 2000)
  assert.deepEqual(problems, [])
})

test('the camera is asked for with a phone', async (t) => {
  const { page } = await begin(t, { hasTouch: true, isMobile: true })
  await button(page, 'Attach a file or picture').tap()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Take a picture').tap()])
  assert.equal(await chooser.element().getAttribute('capture'), 'environment')
})

test('dropped and pasted; text that comes with a picture of itself stays text', async (t) => {
  const { page, problems } = await begin(t)
  const give = (kind: 'drop' | 'paste', files: { name: string; type: string; text: string }[], text = '') => frame(page).evaluate(([kind, files, text]) => {
    const data = new DataTransfer()
    for (const { name, type, text } of files) data.items.add(new File([text], name, { type }))
    if (text) data.setData('text/plain', text)
    const at = document.querySelector('textarea')!
    const event = kind === 'drop' ? new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }) : new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    at.dispatchEvent(event)
    return event.defaultPrevented
  }, [kind, files, text] as const)
  assert.equal(await give('drop', [{ name: 'dropped.txt', type: 'text/plain', text: 'x' }]), true)
  await sees(page, 'dropped.txt')
  assert.equal(await give('paste', [{ name: 'image.png', type: 'image/png', text: 'no picture' }]), true)
  await sees(page, 'image.png')
  assert.equal(await give('paste', [{ name: 'table.png', type: 'image/png', text: 'x' }], 'a table'), false)
  await until(async () => await inside(page).locator('.attached').count() === 2 && await button(page, 'Send').isEnabled())
  // Not a picture that this browser knows: then it is a file like any other.
  assert.equal(await inside(page).locator('.attached img').count(), 0)
  assert.deepEqual(problems, [])
})

test('a web page or drawing in a file runs nothing, loads nothing and cannot get out', async (t) => {
  const { page, home } = await begin(t)
  let asked = 0
  await page.context().route(/evil\.example/, (route) => { asked++; return route.abort() })
  const evil = `<h1>Report</h1><script>parent.postMessage({ go: 'terminal' }, '*'); top.location = 'https://evil.example/s'</script>
    <img src="https://evil.example/i" onerror="document.body.textContent = 'ran'"><a href="https://evil.example/a" id="a">out</a>
    <meta http-equiv="refresh" content="0;url=https://evil.example/m"><iframe src="https://evil.example/f"></iframe>
    <form action="https://evil.example/p"><button id="b">Send it</button></form>`
  await attach(page, words('report.html', evil, 'text/html'), words('draw.svg', `<svg xmlns="http://www.w3.org/2000/svg" onload="document.title='ran'"><text y="20">Drawing</text><script>top.location='https://evil.example/v'</script></svg>`, 'image/svg+xml'), words('evil.csv', '<img src=x onerror=alert(1)>;b\n1;"two\nlines"'))
  await until(() => button(page, 'Send').isEnabled())
  await button(page, 'Send').click()
  await inside(page).locator('.user .file').first().waitFor()
  await card(page, /report\.html/).click()
  const preview = inside(page).frameLocator('dialog iframe')
  await preview.getByText('Report').waitFor()
  await preview.locator('#b').click()
  assert.equal(await inside(page).locator('dialog iframe').getAttribute('sandbox'), '')
  await shoot(page, 'files-html')
  // Last, because the browser shows a refused address as an empty page.
  await preview.locator('#a').click()
  await button(page, 'Close').click()
  await card(page, /evil\.csv/).click()
  await inside(page).locator('dialog table').waitFor()
  assert.deepEqual(await inside(page).locator('dialog th, dialog td').allTextContents(), ['<img src=x onerror=alert(1)>', 'b', '1', 'two\nlines'])
  assert.equal(await inside(page).locator('dialog img').count(), 0)
  await button(page, 'Close').click()
  await card(page, /draw\.svg/).click()
  await preview.getByText('Drawing').waitFor()
  await button(page, 'Close').click()
  assert.equal(page.url(), `${home.site.origin}/`)
  assert.equal(asked, 0, 'nothing went out')
  assert.equal(await button(page, 'Send').count(), 1, 'the chat is still there')
})

test('a PDF: page by page in a locked frame, larger and smaller, a second time too, and a broken one', async (t) => {
  const { page, problems } = await begin(t, { hasTouch: true, isMobile: true })
  const asked: string[] = []
  page.context().on('request', (request) => { asked.push(request.url()) })
  // One that wants to run something, and to reach out.
  const wild = pdf(40, "/OpenAction << /S /JavaScript /JS (app.alert\\('ran'\\); this.submitForm\\('https://example.com/'\\)) >>")
  await attach(page, { name: 'garden.pdf', mimeType: 'application/pdf', buffer: wild }, { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(3000, 0)]) },
    words('about.md', '# How a PDF begins\nThe file starts with %PDF-1.7'), { name: 'long.pdf', mimeType: 'application/pdf', buffer: pdf(3000) })
  await until(async () => await button(page, 'Send').isEnabled(), 'all have arrived')
  await button(page, 'Send').click()
  const shown = inside(page).frameLocator('dialog iframe')
  for (const _ of [1, 2]) {
    await card(page, /garden\.pdf/).click()
    await shown.getByText('Page 1 of 40').waitFor()
    await shown.locator('canvas[aria-label="Page 1"]').waitFor()
    if (_ === 1) await button(page, 'Close').click()
  }
  await shoot(page, 'files-pdf')
  const inner = page.frames().find((one) => one.url().includes('/frames/pdf/'))!
  const colour = () => inner.evaluate(() => { const canvas = document.querySelector('canvas')!; return [canvas.width, ...canvas.getContext('2d')!.getImageData(5, canvas.height - 5, 1, 1).data] })
  const [wide, ...red] = await colour()
  assert.deepEqual(red, [204, 51, 51, 255])
  await shown.getByRole('button', { name: 'Larger' }).click()
  await until(async () => (await colour())[0]! > wide! * 1.4, 'drawn sharper')
  await inner.evaluate(() => { document.querySelector('main')!.scrollTop = 1e9 })
  await shown.getByText('Page 40 of 40').waitFor()
  await shown.locator('canvas[aria-label="Page 40"]').waitFor()
  assert.ok(await shown.locator('canvas').count() < 6, 'only what is near is drawn')
  assert.equal(page.workers().length, 1, 'read beside the page')
  assert.equal(await inner.evaluate(() => fetch('/').then(() => 'got', () => 'refused')), 'refused')
  await button(page, 'Close').click()
  await card(page, /broken\.pdf/).click()
  await shown.getByText('This file cannot be shown').waitFor()
  await button(page, 'Close').click()
  await card(page, /about\.md/).click()
  await sees(page, 'The file starts with %PDF-1.7')
  await button(page, 'Close').click()
  await card(page, /long\.pdf/).click()
  await shown.getByText('Page 1 of 3000').waitFor()
  const took = await page.frames().find((one) => one.url().includes('/frames/pdf/'))!.evaluate(() => {
    const before = performance.now()
    document.getElementById('larger')!.click()
    return performance.now() - before
  })
  assert.ok(took < 1000, `larger took ${took} ms`)
  assert.deepEqual(asked.filter((url) => /example\.com/.test(url)), [])
  assert.deepEqual(problems.filter((words) => !/fetch|Content Security Policy|connect/i.test(words)), [])
})

test('a file on its way stays with its own conversation, and one that cannot be sent says why', async (t) => {
  const { page } = await begin(t)
  await inside(page).getByLabel('Message for Claude').fill('first')
  await button(page, 'Send').click()
  await sees(page, 'you said first')
  let go = () => {}
  const held = new Promise<void>((then) => { go = then })
  await page.route(/files\/piece/, async (route) => { await held; await route.continue() })
  await attach(page, words('slow.txt', 'slow'))
  await sees(page, 'slow.txt')
  assert.equal(await button(page, 'Send').isEnabled(), false)
  await button(page, 'New conversation').click()
  await sees(page, 'What can Claude do for you?')
  assert.equal(await inside(page).locator('.attached').count(), 0)
  // It arrives while another one is open, and the page is loaded anew before anybody looks.
  go()
  await until(() => page.evaluate(() => /"id":"[^"]+","name":"slow.txt"/.test(localStorage.getItem('drafts') ?? '')), 'its own draft knows it')
  await page.reload()
  await button(page, 'Conversations').click()
  await inside(page).getByRole('list').getByRole('button', { name: 'first', exact: true }).click()
  await sees(page, 'slow.txt')
  await until(() => button(page, 'Send').isEnabled())
  // Known as arrived, also after a reload.
  await page.reload()
  await sees(page, 'slow.txt')
  await until(() => button(page, 'Send').isEnabled())
  await page.route(/files\/begin/, (route) => route.fulfill({ status: 507, json: { error: 'The disk is too full.' } }))
  await attach(page, words('more.txt', 'x'))
  await sees(page, 'The disk is too full.')
  assert.equal(await button(page, 'Send').isEnabled(), false, 'not without the person seeing it')
  await button(page, 'Remove more.txt').click()
  await button(page, 'Send').click()
  await inside(page).locator('.user .file').waitFor()
})

test('what was attached is still there after a reload, and a lost connection is tried again', async (t) => {
  const { page } = await begin(t)
  let tries = 0
  await page.route(/files\/piece/, (route) => ++tries < 3 ? route.abort() : route.continue())
  await attach(page, words('keep.txt', 'x'))
  await until(() => button(page, 'Send').isEnabled())
  assert.equal(tries, 3)
  await page.reload()
  await sees(page, 'keep.txt')
  await until(() => button(page, 'Send').isEnabled())
})

test('Claude hands over a picture and a file: seen with where they came from, and downloaded', async (t) => {
  const { page, home, problems } = await begin(t)
  const { buffer } = await picture(page, 'chart.png', 300, 200)
  writeFileSync(join(home.userHome, 'chart.png'), buffer)
  writeFileSync(join(home.userHome, 'false.png'), 'no picture')
  writeFileSync(join(home.userHome, 'answer'), ['chart.png', 'false.png', 'none.zip'].map((name) => `[[file: ${home.userHome}/${name}]]`).join('\n\n'))
  await inside(page).getByLabel('Message for Claude').fill('text answer')
  await button(page, 'Send').click()
  assert.equal(await shownWidth(page, '.handed .picture img'), 300)
  await sees(page, `From ${home.userHome}/chart.png`)
  await sees(page, 'Claude wanted to hand over a file. It is not there.')
  await sees(page, `From ${home.userHome}/none.zip`)
  await card(page, /false\.png/).waitFor()
  await shoot(page, 'files-handed')
  await button(page, 'Picture chart.png').click()
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download').click()])
  assert.ok(readFileSync(await download.path()).equals(buffer))
  assert.deepEqual(problems, [])
})

test('a file that was still on its way at a reload is missed, not forgotten', async (t) => {
  const { page } = await begin(t)
  await page.route(/files\/piece/, () => { /* never arrives */ })
  await attach(page, words('big.bin', 'x'))
  await sees(page, 'big.bin')
  await page.reload()
  await sees(page, 'This did not arrive. Attach it again.')
  assert.equal(await button(page, 'Send').isEnabled(), false)
  await button(page, 'Remove big.bin').click()
  await inside(page).getByLabel('Message for Claude').fill('hello')
  await button(page, 'Send').click()
  await sees(page, 'you said hello')
})
})
