/** The Claude page's connection, with a stand-in for `claude`. */
import assert from 'node:assert/strict'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { startInTerminal } from '../src/pty.ts'
import { TICKET_TTL } from '../src/live.ts'
import { SESSION_IDLE } from '../src/store.ts'
import { Browser, LivePage, SoftPasskey, setUpHome, tempFolder, until } from './helpers.ts'

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

// Side by side: each has its own home base and its own stand-in.
describe('the connection', { concurrency: 8 }, () => {
test('a ticket works once, for seconds, for one signed-in person', async (t) => {
  const { home, browser } = await setUpHome(t)
  const ticket = async () => (await browser.post('/api/sections/terminal/ticket')).body.ticket as string
  const isIn = async (options: Parameters<typeof LivePage.open>[1]) => {
    const page = await LivePage.open(browser, options)
    return !page.refused
  }
  const first = await ticket()
  assert.ok(await isIn({ ticket: first }))
  assert.equal(await isIn({ ticket: first }), false, 'a second time')
  assert.equal(await isIn({ ticket: '' + 'x'.repeat(43) }), false, 'made up')
  assert.equal(await isIn({ origin: home.site.origin }), false, 'from our own page')
  assert.equal(await isIn({ origin: 'https://example.org' }), false, 'from another website')
  assert.equal(await isIn({ host: 'example.org' }), false, 'under another name')
  assert.equal(await isIn({ path: '/live/other' }), false, 'for another section')

  const late = await ticket()
  home.clock.ahead += TICKET_TTL
  assert.equal(await isIn({ ticket: late }), false, 'too late')

  const left = await ticket()
  await browser.post('/api/logout')
  assert.equal(await isIn({ ticket: left }), false, 'signed out meanwhile')
  assert.equal((await browser.post('/api/sections/terminal/ticket')).status, 401)
})

test('claude starts as it is: only settings and words added, own folder, its questions on, our traces gone', async (t) => {
  const { home, browser } = await setUpHome(t)
  Object.assign(home.env, { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'x', CLAUDE_CONFIG_DIR: '/keep', HOME_BASE_DATA: 'x', TMUX: 'x', MINE: 'yes' })
  const page = await LivePage.open(browser)
  assert.equal(page.state.status, 'off')
  assert.equal(page.state.folder, '~/claude-workspace')
  await page.start()
  const [start] = home.starts()
  assert.deepEqual([start.args.length, start.args[0], start.args[2]], [4, '--settings', '--append-system-prompt'])
  // To hear which conversation it is, and to keep keys out of it. Nothing about permissions.
  const settings = JSON.parse(start.args[1])
  assert.deepEqual(Object.keys(settings).sort(), ['env', 'hooks'])
  assert.deepEqual(Object.keys(settings.env).sort(), ['CLAUDE_CODE_DISABLE_FILE_MENTIONS', 'CLAUDE_CODE_SHELL_PREFIX'])
  assert.deepEqual(Object.keys(settings.hooks).sort(), ['PostToolBatch', 'PostToolUse', 'PreToolUse', 'SessionStart', 'SubagentStop', 'UserPromptSubmit'])
  assert.equal(start.cwd, join(home.userHome, 'claude-workspace'))
  assert.equal(statSync(start.cwd).mode & 0o777, 0o700)
  assert.equal(start.umask, 0o022)
  assert.equal(start.env.CLAUDE_CONFIG_DIR, '/keep')
  assert.equal(start.env.MINE, 'yes')
  for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'HOME_BASE_DATA', 'TMUX']) assert.equal(start.env[name], undefined, name)
})

test('a claude gets no other terminal, nor anything else that home base has open', { skip: !existsSync('/proc/self/fd') }, async (t) => {
  const homes = await Promise.all([setUpHome(t), setUpHome(t), setUpHome(t)])
  for (const { browser } of homes) await (await LivePage.open(browser)).start()
  for (const { home } of homes) {
    const open = `/proc/${home.starts()[0].pid}/fd`
    const links = readdirSync(open).map((fd) => { try { return readlinkSync(`${open}/${fd}`) } catch { return '' } })
    assert.ok(links.some((link) => link.startsWith('/dev/pts/')))
    assert.deepEqual(links.filter((link) => /ptmx|sqlite|running\.lock/.test(link)), [])
  }
})

test('the text box sends text as text, and sends it', async (t) => {
  const { browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('two\nlines \x1b[201~\x03 é 日本')
  await page.sees('you said "two\\nlines [201~ é 日本"')
  await until(() => page.messages.some(({ type, id }) => type === 'said' && id === 1))
  page.input('\x1b[A')
  await page.sees('key "\\u001b[A"')
})

test('the conversation outlives the page, and another device sees the same', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('remember me')
  await page.sees('you said "remember me"')
  page.say('clock')
  await page.sees('tick 2')
  page.socket.terminate()
  await until(() => page.closed !== null)

  const phone = new Browser(home)
  await phone.signIn(laptop)
  const there = await LivePage.open(phone)
  await there.sees('you said "remember me"')
  const back = await LivePage.open(browser)
  await back.sees('you said "remember me"')
  const ticks = (text: string) => [...text.matchAll(/tick (\d+)/g)].map(([, n]) => Number(n))
  await until(() => ticks(back.output).at(-1)! > 20)
  const seen = ticks(back.output)
  assert.deepEqual(seen, seen.map((_, i) => i + 1), 'nothing missing or double where the copy ends')

  there.say('from the phone')
  await back.sees('from the phone')
  assert.equal(home.starts().length, 1)
})

test('a copy also carries what the program set: full screen, mouse and cursor', async (t) => {
  const { browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('mouse')
  await page.sees('full screen')
  const again = await LivePage.open(browser)
  await again.sees('full screen')
  for (const mode of ['?1049h', '?1000h', '?1006h', '?25l', '?2004h']) assert.ok(again.output.includes(mode), mode)
})

test('the server answers what programs ask the terminal, once', async (t) => {
  const { browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await LivePage.open(browser)
  await page.start()
  page.say('ask')
  await page.sees('rgb:1b1b/1b1b/1919')
  await page.sees('key "\\u001b[?1;2c"')
  assert.equal(page.output.split('?1;2c').length, 2)
})

test('lots of output: a page that keeps up gets the end, one that does not gets no pile', async (t) => {
  const { browser } = await setUpHome(t)
  const quick = await LivePage.open(browser)
  await quick.start()
  const slow = await LivePage.open(browser)
  await until(() => slow.copies.length)
  slow.keepsUp = false
  quick.say('lots')
  await quick.sees('all done', 20_000)
  const sent = slow.messages.reduce((sum, { data = '' }) => sum + data.length, 0)
  assert.ok(sent < 700_000, `${sent} characters`)
  slow.tell({ type: 'shown', bytes: 1e9 })
  await slow.sees('all done')
  slow.keepsUp = true
  slow.tell({ type: 'shown', bytes: 1e9 })
  const copies = slow.copies.length
  quick.say('still here')
  await quick.sees('you said "still here"')
  await slow.sees('you said "still here"')
  assert.equal(slow.copies.length, copies, 'it follows again, and does not get one copy after another')
})

test('the terminal takes the size of the device last used, within limits', async (t) => {
  const { browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  page.tell({ type: 'size', cols: 45, rows: 30 })
  await page.start()
  page.say('size')
  await page.sees('size 45x30')
  const wide = await LivePage.open(browser)
  await until(() => wide.copies.length)
  assert.deepEqual([wide.copies[0].cols, wide.copies[0].rows], [45, 30])
  wide.tell({ type: 'size', cols: 120, rows: 40 })
  await page.sees('now 120x40')
  assert.ok(page.messages.some(({ type, cols }) => type === 'size' && cols === 120))
  wide.tell({ type: 'size', cols: 1e9, rows: 'x' })
  await page.sees('now 300x5')
})

test('stop, continue and start over', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  const other = await LivePage.open(browser)
  await page.start()
  page.say('first talk')
  await page.sees('you said "first talk"')
  page.tell({ type: 'stop', run: 0 })
  page.tell({ type: 'start', run: 0 })
  page.say('still there')
  await page.sees('you said "still there"')
  page.say('first talk')
  await until(() => page.output.split('you said "first talk"').length === 3)
  page.tell({ type: 'stop', run: 1 })
  await other.status('ended')
  assert.equal(isRunning(home.starts()[0].pid), false)

  await page.start({ goOn: true })
  await page.sees('Going on after: first talk')
  // Pressed on both devices: one new conversation.
  page.tell({ type: 'again', run: 2 })
  other.tell({ type: 'again', run: 2 })
  await until(() => page.state.run === 3 && page.state.status === 'running')
  await until(() => home.starts().length === 3)
  assert.deepEqual(home.starts().map(({ args }) => args.includes('--resume')), [false, true, false])
  await page.sees('> ')
  page.say('bye')
  await page.status('ended')
  assert.ok(page.output.includes('goodbye'))
})

test('continue takes our own last conversation, also after /clear, and only if something was said', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  const again = async (goOn: boolean) => {
    page.tell({ type: 'stop', run: page.state.run })
    await page.status('ended')
    page.output = ''
    await page.start({ goOn })
  }
  await page.start()
  page.tell({ type: 'stop', run: 1 })
  await page.status('ended')
  assert.equal(page.state.begun, false, 'nothing was said')
  page.output = ''
  await page.start()
  page.say('ours')
  await page.sees('you said "ours"')
  page.say('clear')
  await page.sees('cleared')
  page.say('ours after clear')
  await page.sees('you said "ours after clear"')
  // Someone uses claude in the same folder, outside home base.
  mkdirSync(join(home.userHome, 'kept'), { recursive: true })
  writeFileSync(join(home.userHome, 'kept/elsewhere'), 'not ours')
  await again(true)
  assert.equal(page.state.begun, true)
  assert.match(page.output, /Going on after: ours after clear/)
  const { session_id } = JSON.parse(readFileSync(join(home.folder, readdirSync(home.folder).find((name) => name.startsWith('conversation-'))!), 'utf8'))
  assert.deepEqual(home.starts().at(-1).args.slice(0, 2), ['--resume', session_id])
})

test('numbers that would keep a terminal busy for ever do nothing, whole or in pieces', async (t) => {
  const { browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('counts')
  await page.sees('counted')
  assert.doesNotMatch(page.output, /\d{4,}[STLMIZb]/, 'the pages do not get them either')
  page.say('still here')
  await page.sees('you said "still here"')
})

test('a copy of the screen that hangs all the same: home base goes on, and Claude is stopped', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('stuck')
  const begin = Date.now()
  // From one answer to the next, with the pause between them: it can also stand still in that pause.
  const took: number[] = []
  for (let last = begin; page.state.status === 'running' && last - begin < 9000;) {
    await new Promise((next) => setTimeout(next, 100))
    assert.equal((await browser.get('/api/me')).status, 200)
    took.push(Date.now() - last)
    last = Date.now()
  }
  // It hangs for five seconds. If home base hung with it, there would be hardly any answers, and one that took as long.
  // One of 0.8 s can be this computer: seen with the tests of this file side by side on one that is busy.
  took.sort((a, b) => a - b)
  assert.ok(took.length >= 10 && took[took.length >> 1]! < 600 && took.at(-1)! < 3000, `${took.length} answers, in ms: ${took}`)
  await page.status('ended')
  await until(() => page.messages.some(({ type, text }) => type === 'problem' && /kept its screen busy/.test(text)))
  assert.equal(isRunning(home.starts()[0].pid), false)
  assert.ok(!page.output.includes('2147483647'), 'no page got it')
  page.output = ''
  await page.start()
  page.say('again')
  await page.sees('you said "again"')
})

test('home base stops while the copy of the screen hangs', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('stuck')
  await new Promise((next) => setTimeout(next, 500))
  const begin = Date.now()
  await home.stop()
  assert.ok(Date.now() - begin < 8000)
})

test('what claude prints as an error is on its terminal', { skip: !existsSync('/proc/self/fd') }, async (t) => {
  const { browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('stderr')
  await page.sees('errors go to /dev/pts/')
})

test('a message never answers a question of Claude, however early it is sent', async (t) => {
  const { home, browser } = await setUpHome(t)
  const user = home.userHome
  for (const name of ['slow', 'asks-trust', 'asks-auto']) writeFileSync(join(user, name), '')
  const answers = () => existsSync(join(user, 'answers')) ? readFileSync(join(user, 'answers'), 'utf8').trim().split('\n') : []
  const page = await LivePage.open(browser)
  const held = async (data: string) => {
    const before = page.messages.length
    page.say(data)
    await until(() => page.messages.slice(before).some(({ type }) => type === 'held'), 'the text comes back')
    assert.ok(!page.messages.some(({ type, id }) => type === 'said' && id === 1))
  }
  await until(() => page.state.installed)
  page.tell({ type: 'start', run: 0 })
  await until(() => page.state.run === 1)
  // Before it shows anything, and just before the first question comes.
  await held('at once')
  await held('y')
  await page.sees('trust?')
  // What already stands before the cursor there is not our text.
  await held('Ye')
  page.tell({ type: 'say', run: 1, data: ' ', id: 2 })
  await wait(300)
  assert.deepEqual(answers(), [])
  // The keys do answer, and do not wait behind a message.
  page.say('not yet')
  page.input('\r')
  await until(() => answers().length === 1, 'answered at once', 1000)
  // By now the hook has said that the conversation began. Still no reason to send Enter.
  await page.sees('auto?')
  await until(() => page.messages.filter(({ type }) => type === 'held').length === 4)
  await held('1')
  assert.deepEqual(answers(), ['trust'])
  page.input('\r')
  await page.sees('> ')
  page.say('now it can')
  await page.sees('you said "now it can"')
  assert.deepEqual(answers(), ['trust', 'auto'])
})

test('a question that comes up while a message is being sent is not answered by it', async (t) => {
  await Promise.all([0, 10, 30, 50, 75, 100].map(async (ms) => {
    const { home, browser } = await setUpHome(t)
    const page = await LivePage.open(browser)
    await page.start()
    page.say(`race${ms}`)
    await page.sees('late?')
    await wait(2500)
    assert.equal(existsSync(join(home.userHome, 'answers')), false, `after ${ms} ms`)
  }))
})

test('a claude that does not know the key for sending: the page says that the text still stands there', async (t) => {
  const { home, browser } = await setUpHome(t)
  writeFileSync(join(home.userHome, 'old'), '')
  const page = await LivePage.open(browser)
  await page.start()
  page.say('hello')
  await until(() => page.messages.some(({ type }) => type === 'stands'))
  page.input('\r')
  await page.sees('you said "hello"')
})

test('what two devices send at the same moment stays two messages', async (t) => {
  const { browser } = await setUpHome(t)
  const [one, two] = [await LivePage.open(browser), await LivePage.open(browser)]
  await one.start()
  one.say('from one')
  two.say('from two')
  await one.sees('you said "from one"')
  await one.sees('you said "from two"')
})

test('text left over when a program ends lands in no file, and a late resize does nothing', async (t) => {
  const folder = tempFolder(t)
  const files: string[] = []
  // One after the other: side by side it goes wrong far less often.
  for (let i = 0; i < 12; i++) {
    let done = () => {}
    const ended = new Promise<void>((resolve) => { done = resolve })
    const running = startInTerminal(
      { file: '/bin/sleep', args: ['60'], folder, env: { PATH: '/usr/bin:/bin' }, umask: 0o022, cols: 80, rows: 24 }, () => {}, done)
    await wait(150)
    running.write('typed text '.repeat(33_000))
    await wait(20)
    running.stop()
    const open: number[] = []
    const opening = setInterval(() => {
      files.push(join(folder, `${i}-${open.length}`))
      open.push(openSync(files.at(-1)!, 'w'))
      running.resize(81, 25)
    }, 0)
    await ended
    await wait(40)
    clearInterval(opening)
    open.forEach((fd) => closeSync(fd))
  }
  assert.deepEqual(files.filter((file) => statSync(file).size), [])
})

test('what waits its turn is not for the next claude', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  for (let i = 0; i < 10; i++) { page.say(`old text ${i}`); page.input('old keys') }
  page.tell({ type: 'again', run: 1 })
  // Typed on a page that still showed the first one.
  await until(() => home.starts().length === 2)
  page.tell({ type: 'input', run: 1, data: 'old keys' })
  page.tell({ type: 'say', run: 1, data: 'old text', id: 2 })
  await until(() => page.state.run === 2 && page.state.status === 'running' && page.output.includes('> '))
  await wait(2500)
  page.say('new')
  await page.sees('you said "new"')
  assert.ok(!page.output.includes('old'), page.output)
})

test('home base crashes: a claude that ignores the hang-up ends too', async (t) => {
  // Something that starts a program like home base does, and is then killed.
  const pidFile = join(tempFolder(t), 'pid')
  const code = `import { startInTerminal } from ${JSON.stringify(new URL('../src/pty.ts', import.meta.url).href)}
    startInTerminal({ file: '/bin/sh', args: ['-c', 'trap "" HUP; echo $$ > "$0"; while :; do sleep 1; done', ${JSON.stringify(pidFile)}], folder: '/', env: { PATH: '/usr/bin:/bin' }, umask: 18, cols: 80, rows: 24 }, () => {}, () => {})`
  const crashing = spawn(process.execPath, ['--input-type=module-typescript', '-e', code], { stdio: 'ignore' })
  const pid = Number(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim()))
  crashing.kill('SIGKILL')
  await until(() => !isRunning(pid), 'it has ended', 8000)
})

test('a program that ignores the request to stop is ended', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  page.say('stubborn')
  await page.sees('will not stop')
  page.tell({ type: 'stop', run: 1 })
  await page.status('ended', 7000)
  assert.equal(isRunning(home.starts()[0].pid), false)
})

test('home base stops while the process with the terminal hangs', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  const { pid } = home.starts()[0]
  const holder = Number(/^PPid:\s+(\d+)$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))![1])
  process.kill(holder, 'SIGSTOP')
  t.after(() => { try { process.kill(holder, 'SIGKILL') } catch { /* as it should */ } })
  const begin = Date.now()
  await home.stop()
  assert.ok(Date.now() - begin < 8000)
  await until(() => !isRunning(pid), 'Claude has ended too')
})

test('after a restart of home base Claude has stopped and can go on', async (t) => {
  const place = tempFolder(t)
  const { home, browser, laptop } = await setUpHome(t, { place })
  const page = await LivePage.open(browser)
  await page.start()
  page.say('before the restart')
  await page.sees('you said "before the restart"')
  await home.stop()
  assert.equal(isRunning(home.starts()[0].pid), false, 'nothing is left behind')

  const { start } = await import('./helpers.ts')
  const next = new Browser(await start(t, { place }))
  // The passkey belongs to the name localhost, so it still works on the new port.
  await next.signIn(laptop)
  const back = await LivePage.open(next)
  assert.deepEqual([back.state.status, back.state.begun], ['off', true])
  await back.start({ goOn: true })
  await back.sees('Going on after: before the restart')
})

test('signing out, removing a device and reset close open pages; others stay', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const phoneKey = new SoftPasskey()
  await browser.addDevice(laptop, phoneKey)
  const phone = new Browser(home)
  await phone.signIn(phoneKey)
  const mine = await LivePage.open(browser)
  const theirs = await LivePage.open(phone)
  await mine.start()

  const id = (await browser.devices()).find(({ name }) => name === 'Phone')!.id
  const begin = Date.now()
  assert.equal((await browser.removeDevice(id, laptop)).status, 200)
  await until(() => theirs.closed === 4401)
  assert.ok(Date.now() - begin < 500, 'at once')
  assert.equal(mine.closed, null)

  // Several times, because the look every second could be just in time once.
  for (let i = 0; i < 5; i++) {
    const second = new Browser(home)
    await second.signIn(laptop)
    const secondPage = await LivePage.open(second)
    await second.post('/api/logout')
    await until(() => secondPage.closed === 4401, 'closed at once', 300)
  }
  assert.equal(mine.closed, null)

  // What the reset command does, from another process. Nothing typed after it arrives.
  home.store.resetPerson(home.owner.id)
  mine.input('too late')
  await until(() => mine.closed === 4401)
  assert.ok(!mine.output.includes('too late'))
  assert.ok(isRunning(home.starts()[0].pid), 'Claude itself goes on')
})

test('an open page alone does not keep a session alive, using it does', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  await page.start()
  home.clock.ahead += SESSION_IDLE - 60_000
  page.input('x')
  await page.sees('> x')
  home.clock.ahead += SESSION_IDLE - 60_000
  // What the page sends by itself.
  page.tell({ type: 'shown', bytes: 1 })
  page.tell({ type: 'size', cols: 50, rows: 20 })
  page.tell({ type: 'alive' })
  await until(() => page.messages.some(({ type }) => type === 'alive'))
  home.clock.ahead += 61_000
  await until(() => page.closed === 4401)
})

test('the folder: chosen, made, refused, and only while Claude is off', async (t) => {
  const { home, browser } = await setUpHome(t)
  const page = await LivePage.open(browser)
  const choose = (path: string) => page.tell({ type: 'folder', run: page.state.run, path })
  const problems = () => page.messages.filter(({ type }) => type === 'problem').length
  choose('relative')
  await until(() => problems() === 1)
  writeFileSync(join(home.userHome, 'file'), '')
  choose('~/file')
  await until(() => problems() === 2)
  mkdirSync(join(home.userHome, 'photos'), { mode: 0o755 })
  choose('~/photos/')
  await until(() => page.state.folder === '~/photos')
  assert.equal(statSync(join(home.userHome, 'photos')).mode & 0o777, 0o755, 'an existing folder stays as it is')
  await page.start()
  assert.equal(home.starts()[0].cwd, join(home.userHome, 'photos'))
  choose('~/other')
  page.say('hello')
  await page.sees('you said "hello"')
  assert.equal(page.state.folder, '~/photos')
})

test('not installed and not signed in are said, and noticed when solved', async (t) => {
  const empty = tempFolder(t)
  const { home, browser } = await setUpHome(t, { claude: empty })
  home.env.PATH = '/usr/bin:/bin'
  const page = await LivePage.open(browser)
  await until(() => page.state.signedIn === null && page.state.installed === false)
  const before = page.messages.length
  page.tell({ type: 'start', run: 0 })
  await until(() => page.messages.length > before)

  // Installed where the installer puts it, which is not on our PATH.
  mkdirSync(join(home.userHome, '.local/bin'), { recursive: true })
  writeFileSync(join(home.userHome, '.local/bin/claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  page.tell({ type: 'look' })
  await until(() => page.state.installed && page.state.signedIn === false)
  assert.equal(page.state.status, 'off')
})

test('nonsense from a page changes nothing', async (t) => {
  const { browser } = await setUpHome(t)
  const steady = await LivePage.open(browser)
  await steady.start()
  for (const raw of ['not json', 'null', '7', '[]', '{}', '{"type":"size"}', '{"type":"input","data":7}', '{"type":"shown","bytes":-5}', '{"type":"shown","bytes":"x"}', '{"type":"folder","run":1,"path":"/"}']) {
    const page = await LivePage.open(browser)
    page.socket.send(raw)
    page.socket.close()
    await until(() => page.closed !== null)
  }
  steady.say('fine')
  await steady.sees('you said "fine"')
})
})
