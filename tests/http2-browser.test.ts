/** The chat through a real nginx with HTTP/2: files, the live connection and the sound. */
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { person, press, speaking } from './browser-helpers.ts'
import { askLink, cli } from './cli.ts'
import { FAKE_CLAUDE, tempFolder, until } from './helpers.ts'
import { NAME, nginx, noNginx } from './nginx.ts'
import { soundPrograms } from './sound-programs.ts'

test('through HTTP/2: a file of 3 MB, a message and dictation', { skip: noNginx }, async (t) => {
  const place = tempFolder(t)
  const data = join(place, 'data')
  mkdirSync(join(place, 'user'))
  const more = { ...soundPrograms(FAKE_CLAUDE), HOME: join(place, 'user') }
  const lines = cli(t, data, `address https://${NAME}`)
  await lines.ended
  for (const page of ['claude on', 'chat on']) await cli(t, data, page).ended
  const proxy = await nginx(t, lines.output(), undefined, { http2: true })
  const home = cli(t, data, '', { more })
  const link = await askLink(t, data, home, /https:\/\/home\.example\.org\/#setup=[\w-]{43}/)
  const { chrome, recording } = await speaking('http2', proxy.browserFlags)
  t.after(async () => { await chrome.close(); rmSync(recording, { force: true }) })
  const { page, problems } = await person(t, { permissions: ['microphone'] }, chrome)
  const chat = page.frameLocator('iframe')
  const button = (name: string) => chat.getByRole('button', { name, exact: true })
  const box = chat.getByLabel('Message for Claude')

  await page.goto(link)
  await press(page, 'Set up my passkey')
  await chat.getByText('What can Claude do for you?').waitFor()

  const file = randomBytes(3 << 20)
  await chat.locator('#say input[multiple]').setInputFiles([{ name: 'large.bin', mimeType: 'application/octet-stream', buffer: file }])
  await until(() => button('Send').isEnabled(), 'the file has arrived', 9000)
  const [folder] = readdirSync(join(data, 'files'))
  const kept = readdirSync(join(data, 'files', folder!), { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
  assert.ok(kept.some((one) => readFileSync(join(one.parentPath, one.name)).equals(file)), 'the same bytes')
  await box.fill('hello')
  await button('Send').click()
  await chat.getByText('you said hello').first().waitFor()

  await button('Dictate').click()
  await chat.getByText(/^Listening/).first().waitFor({ timeout: 12_000 })
  await page.waitForTimeout(500)
  await button('Stop dictating').click()
  await until(async () => /^english \d+ ms/.test(await box.inputValue()), 'the words', 12_000)

  // Ordinary requests over HTTP/2; the browser opens the live connections over HTTP/1.1 beside it.
  const log = proxy.log()
  assert.match(log, /"POST \S*file\S* HTTP\/2\.0" 200/)
  assert.match(log, /"GET \/live\/\S* HTTP\/1\.1" 101/)
  assert.doesNotMatch(log.replace(/.*\/live\/.*/g, ''), /HTTP\/1\.1"/)
  assert.deepEqual(problems, [])
})
