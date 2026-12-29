/** A real browser for the tests, with passkey devices the browser imitates. */
import { existsSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, type TestContext } from 'node:test'
import { chromium, type Browser as Chrome, type BrowserContextOptions, type CDPSession, type Page } from 'playwright-core'
import type { Home } from './helpers.ts'

let chrome: Chrome
before(async () => { chrome = await launch() })
export function launch(args: string[] = []): Promise<Chrome> {
  // For a computer without the libraries the browser needs, unpacked here without installing them.
  const libraries = process.env.HOME_BASE_TEST_LIBS ?? join(homedir(), '.cache/home-base-test-libs/usr/lib/x86_64-linux-gnu')
  return chromium.launch({ args, env: { ...process.env as any, ...(existsSync(libraries) && { LD_LIBRARY_PATH: libraries }) } })
    .catch((error) => { throw new Error(`No browser for the tests. Run: npm run browser\n${error.message}`) })
}
after(() => chrome?.close())

export const PHONE = { width: 360, height: 700 }

export const shots = process.env.HOME_BASE_SHOTS
export const shoot = (page: Page, name: string) => shots && page.screenshot({ path: join(shots, `${name}.png`) })

/** One person at one browser, whose device has its own passkeys. */
export async function person(t: TestContext, options: BrowserContextOptions = {}, browser = chrome) {
  const context = await browser.newContext({ viewport: PHONE, ...options })
  context.setDefaultTimeout(5000)
  t.after(() => context.close())
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(String(error)))
  page.on('console', (line) => { if (/Content Security Policy|Refused/.test(line.text())) problems.push(line.text()) })
  const devtools = await context.newCDPSession(page)
  await devtools.send('WebAuthn.enable')
  return { context, page, devtools, problems, device: await addAuthenticator(devtools, 'internal') }
}
export async function addAuthenticator(devtools: CDPSession, transport: 'internal' | 'usb' | 'cable') {
  const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport, hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  return authenticatorId
}
export const linkOf = (home: Home, secret = home.newLink()) => `${home.site.origin}/#setup=${secret}`
export const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
export const heading = (page: Page, name: string) => page.getByRole('heading', { name }).waitFor()
export async function setUp(page: Page, home: Home) {
  await page.goto(linkOf(home))
  await press(page, 'Set up my passkey')
  await claudeShown(page)
}
/** The Claude section is there and connected. */
export const claudeShown = (page: Page) => page.frameLocator('iframe').getByText('Claude is not running').waitFor()

/** A browser whose microphone plays a recording. */
export async function speaking(name: string, flags: string[] = []): Promise<{ chrome: Chrome; recording: string }> {
  // Shaped like speech: the browser takes a plain tone for noise.
  const rate = 48_000
  const sound = Buffer.alloc(20 * rate * 2)
  for (let i = 0; i < sound.length / 2; i++) {
    const t = i / rate
    const value = 0.5 * Math.sin(2 * Math.PI * (150 * t + 8 * Math.sin(2 * Math.PI * 1.3 * t))) * (0.6 + 0.4 * Math.sin(8 * Math.PI * t)) +
      0.3 * Math.sin(2 * Math.PI * (600 * t + 60 * Math.sin(2 * Math.PI * 2.1 * t))) * (0.5 + 0.5 * Math.sin(6 * Math.PI * t))
    sound.writeInt16LE(Math.round(value * 32767), i * 2)
  }
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + sound.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(sound.length, 40)
  const recording = join(tmpdir(), `home-base-${name}-${process.pid}.wav`)
  writeFileSync(recording, Buffer.concat([head, sound]))
  const chrome = await launch([...flags, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${recording}`])
  return { chrome, recording }
}
