/** Dictation on the server: who gets in, the way of the sound, and what is left of it. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'
import { WebSocket } from 'ws'
import { SoundPrograms } from '../src/sound-programs.ts'
import { FAKE_CLAUDE, setUpHome, tempFolder, until, type Browser, type Home } from './helpers.ts'
import { soundPrograms } from './sound-programs.ts'

/** A plain tone, from its very first moment. */
function speech(ms: number): Buffer {
  const sound = Buffer.alloc(ms * 48)
  for (let i = 0; i < sound.length; i += 2) sound.writeInt16LE(Math.round(9000 * Math.cos(i / 20)), i)
  return sound
}
class Speaker {
  socket: WebSocket
  messages: any[] = []
  closed: number | null = null
  refused = false
  constructor(socket: WebSocket) {
    this.socket = socket
    socket.on('message', (raw) => this.messages.push(JSON.parse(String(raw))))
    socket.on('close', (code) => { this.closed = code })
    socket.on('error', () => { this.refused = true })
  }
  static raw(home: Home, ticket: string, origin = home.site.origin, path = '/live/voice') {
    return new Speaker(new WebSocket(`ws://127.0.0.1:${home.port}${path}`, ['home-base', ticket], { headers: { Origin: origin, Host: home.site.host } }))
  }
  static async open(browser: Browser) {
    const one = Speaker.raw(browser.home, (await browser.post('/api/sections/voice/ticket')).body.ticket)
    await until(() => one.socket.readyState === WebSocket.OPEN)
    return one
  }
  tell(message: object) { this.socket.send(JSON.stringify(message)) }
  gets(type: string, limit = 12_000): Promise<any> { return until(() => this.messages.find((one) => one.type === type), `${type}`, limit) }
  /** As fast as a person speaks. */
  async speak(ms: number) {
    const sound = speech(ms)
    const begin = performance.now()
    for (let at = 0; at < sound.length; at += 960) {
      this.socket.send(sound.subarray(at, at + 960))
      await new Promise((next) => setTimeout(next, Math.max(0, begin + (at + 960) / 48 - performance.now())))
    }
  }
  async dictate(ms: number, language = 'english'): Promise<string> {
    this.messages = []
    this.tell({ type: 'listen', language })
    await this.speak(ms)
    this.tell({ type: 'finish' })
    const last = await until(() => this.messages.find(({ type }) => type === 'text' || type === 'problem'), 'words', 15_000)
    return last.text ?? assert.fail(last.why)
  }
}
async function begin(t: TestContext, ...knows: string[]) {
  const all = await setUpHome(t, { chat: true, env: soundPrograms(FAKE_CLAUDE) })
  for (const name of knows) writeFileSync(join(all.home.userHome, name), '')
  return { ...all, speaker: await Speaker.open(all.browser) }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const heard = (text: string) => Number(/(\d+) ms/.exec(text)?.[1])
/** Home base said that words may be missing. */
class Interrupted extends Error {}
/** All of it is heard, or home base says that words may be missing. */
async function whole(speaker: Speaker, ms: number): Promise<string> {
  const text = await speaker.dictate(ms)
  const { why } = speaker.messages.find(({ type }) => type === 'text')
  if (why) throw new Interrupted(`${text} of ${ms}, and it said: ${why}`)
  assert.ok(Math.abs(heard(text) - ms) < 150, `${text} of ${ms}, and nothing says that words are missing`)
  return text
}
/**
 * Home base runs in this process, beside that of other tests. When all of it stands still, no space bar comes, and after
 * 200 ms the stand-in lets go. Only then, and only when home base said it, this is done anew.
 */
async function undisturbed(work: () => Promise<void>): Promise<void> {
  for (let times = 1; ; times++) {
    let [last, still] = [performance.now(), 0]
    const beat = setInterval(() => { const now = performance.now(); still = Math.max(still, now - last); last = now }, 10)
    try { return await work() } catch (error) {
      if (!(error instanceof Interrupted) || still < 150 || times === 4) throw error
    } finally { clearInterval(beat) }
  }
}
const room = (start: any) => /unix:(.*)\/native/.exec(start.env.PULSE_SERVER)![1]!

describe('dictation', { concurrency: 8 }, () => {
test('what is said from the first moment on is heard, twice, by one Claude; nothing is sent or kept', (t) => undisturbed(async () => {
  const { home, speaker } = await begin(t)
  // The first long enough to go on after Claude let go of its first recorder.
  for (const ms of [3000, 1000]) {
    assert.match(await whole(speaker, ms), /^english \d+ ms, no microphone, transcribing…$/)
  }
  assert.equal(home.starts().length, 1)
  const [{ args, cwd, pid }] = home.starts()
  assert.equal(cwd, join(home.folder, 'dictation'))
  assert.deepEqual(readdirSync(cwd), [])
  assert.equal(args[args.indexOf('--tools') + 1], '')
  assert.ok(args.includes('--strict-mcp-config'))
  assert.equal(JSON.parse(args[args.indexOf('--settings') + 1]).disableAllHooks, true)
  assert.ok(!existsSync(join(home.userHome, 'sent')))
  assert.ok(!existsSync(join(home.userHome, '.claude')))
  // Another language is another Claude.
  assert.match(await speaker.dictate(500, 'dutch'), /^dutch/)
  await until(() => !alive(pid), 'the first has ended')
  const [first, second] = home.starts().map(room)
  assert.ok(!existsSync(first!) && existsSync(second!))
  await home.stop()
  assert.ok(!existsSync(second!))
  await until(() => !alive(home.starts()[1].pid), 'the second has ended')
}))
for (const stop of [1000, 2000, 5000]) test(`the sound server stands still for ${stop} ms: all is heard, later`, (t) => undisturbed(async () => {
  const { home, speaker } = await begin(t)
  await whole(speaker, 500)
  const server = Number(execFileSync('pgrep', ['-f', `${room(home.starts()[0])}/pulse.pa`], { encoding: 'utf8' }).trim().split('\n')[0])
  setTimeout(() => {
    process.kill(server, 'SIGSTOP')
    setTimeout(() => process.kill(server, 'SIGCONT'), stop)
  }, 1500)
  await whole(speaker, 3000)
}))
test('silence gives no words, and the next time works', async (t) => {
  const { speaker } = await begin(t)
  speaker.tell({ type: 'listen', language: 'english' })
  await speaker.gets('listening')
  speaker.tell({ type: 'finish' })
  assert.equal((await speaker.gets('text')).text, '')
  assert.match(await speaker.dictate(500), /english/)
})
test('Claude asks about the folder: nothing goes on until the person has said yes', async (t) => {
  const { home, speaker } = await begin(t, 'asks-trust')
  mkdirSync(join(home.folder, '.git'))
  speaker.tell({ type: 'listen', language: 'english' })
  assert.equal((await speaker.gets('trust')).folder, home.folder, 'all that it asks about')
  assert.ok(!existsSync(join(home.userHome, 'answers')))
  speaker.tell({ type: 'trust', yes: true })
  await speaker.gets('listening')
  assert.ok(existsSync(join(home.userHome, 'answers')))
})
test('the question about its own empty folder is not asked', async (t) => {
  const { home, speaker } = await begin(t, 'asks-trust')
  assert.match(await speaker.dictate(500), /english \d+ ms/)
  assert.ok(existsSync(join(home.userHome, 'answers')) && !speaker.messages.some(({ type }) => type === 'trust'))
})
test('no is no', async (t) => {
  const { home, speaker } = await begin(t, 'asks-trust')
  mkdirSync(join(home.folder, '.git'))
  speaker.tell({ type: 'listen', language: 'english' })
  await speaker.gets('trust')
  speaker.tell({ type: 'trust', yes: false })
  await speaker.gets('problem')
  assert.ok(!existsSync(join(home.userHome, 'answers')))
})
for (const [name, words] of [['no-voice', /It says: Voice mode needs a Claude.ai account$/], ['deaf', /did not start listening/], ['signed-out', /not signed in/]] as const)
  test(`says why when it cannot: ${name}`, async (t) => {
    const { speaker } = await begin(t, name)
    speaker.tell({ type: 'listen', language: 'english' })
    assert.match((await speaker.gets('problem')).why, words)
  })
test('what stood on its screen before is not taken for an answer', async (t) => {
  const { speaker } = await begin(t, 'news')
  assert.match(await speaker.dictate(500), /english \d+ ms/)
})
test('Claude, its recorder or the sound server stops halfway: the page hears it at once', async (t) => {
  for (const [what, words] of [['claude', /stopped while it was listening/], ['pulseaudio', /stopped while it was listening/], ['arecord', /may be missing/]] as const) {
    const { home, speaker } = await begin(t)
    speaker.tell({ type: 'listen', language: 'english' })
    await speaker.gets('listening')
    await speaker.speak(1000)
    const { pid } = home.starts()[0]
    const [server] = readdirSync('/proc').filter((one) => { try { return /^\d+$/.test(one) && readFileSync(`/proc/${one}/cmdline`, 'utf8').includes(`${room(home.starts()[0])}/pulse.pa`) } catch { return false } })
    process.kill(what === 'claude' ? pid : what === 'pulseaudio' ? Number(server) : Number(execFileSync('pgrep', ['-P', String(pid), 'arecord'], { encoding: 'utf8' })))
    const { type, text, why } = await until(() => speaker.messages.find((one) => one.type === 'text' || one.type === 'problem'), what, 3000)
    assert.match(why, words)
    if (what === 'arecord') assert.ok(type === 'text' && heard(text) > 700, text)
    const next = await speaker.dictate(500)
    assert.ok(Math.abs(heard(next) - 500) < 150, `nothing of before: ${next}`)
  }
})
test('Claude stops listening while the person goes on speaking: the page hears it soon', async (t) => {
  const { home, speaker } = await begin(t)
  speaker.tell({ type: 'listen', language: 'english' })
  await speaker.gets('listening')
  const speaks = speaker.speak(5000)
  await new Promise((next) => setTimeout(next, 1000))
  process.kill(Number(execFileSync('pgrep', ['-P', String(home.starts()[0].pid), 'arecord'], { encoding: 'utf8' })))
  assert.match((await speaker.gets('text', 2000)).why, /stopped listening by itself/)
  await speaks
})
test('Claude stops listening just before the person ends: the page says that words may be missing', async (t) => {
  const { home, speaker } = await begin(t)
  speaker.tell({ type: 'listen', language: 'english' })
  await speaker.gets('listening')
  const speaks = speaker.speak(2000)
  await new Promise((next) => setTimeout(next, 1850))
  process.kill(Number(execFileSync('pgrep', ['-P', String(home.starts()[0].pid), 'arecord'], { encoding: 'utf8' })))
  await speaks
  speaker.tell({ type: 'finish' })
  assert.match((await speaker.gets('text')).why, /may be missing/)
})
test('the space bar seems let go for a moment, on a busy machine: the page says that words may be missing', async (t) => {
  const { home, speaker } = await begin(t)
  speaker.tell({ type: 'listen', language: 'english' })
  await speaker.gets('listening')
  const speaks = speaker.speak(2500)
  await new Promise((next) => setTimeout(next, 1200))
  const holder = Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${home.starts()[0].pid}/status`, 'utf8'))![1])
  process.kill(holder, 'SIGSTOP')
  setTimeout(() => process.kill(holder, 'SIGCONT'), 300)
  await speaks
  speaker.tell({ type: 'finish' })
  assert.match((await speaker.gets('text')).why, /may be missing/)
})
test('without the programs it offers to get them', async (t) => {
  const { browser } = await setUpHome(t, { chat: true, env: { PATH: `${FAKE_CLAUDE}:${tempFolder(t)}` } })
  const speaker = await Speaker.open(browser)
  speaker.tell({ type: 'listen', language: 'english' })
  assert.equal((await speaker.gets('problem')).offer, 'fetch')
  // And on a system without apt the person hears what to do.
  speaker.messages = []
  speaker.tell({ type: 'fetch' })
  assert.match((await speaker.gets('problem')).why, /Debian and Ubuntu/)
})
test('only our own page gets in, with a ticket of its own', async (t) => {
  const { home, browser } = await begin(t)
  const ticket = async (section = 'voice') => (await browser.post(`/api/sections/${section}/ticket`)).body.ticket as string
  const tries: [string, string?, string?][] = [[await ticket(), 'null'], [await ticket(), 'https://evil.example'], [await ticket('chat')], [await ticket(), 'null', '/live/chat'], [await ticket('chat'), undefined, '/live/chat'], ['x']]
  for (const [given, origin, path] of tries) {
    const one = Speaker.raw(home, given, origin, path)
    await until(() => one.refused, `refused: ${origin} ${path}`)
  }
  browser.key = 'wrong'
  assert.equal((await browser.post('/api/sections/voice/ticket')).status, 401)
})
test('signing out ends it at once, and Claude goes along', async (t) => {
  const { home, browser, speaker } = await begin(t)
  speaker.tell({ type: 'listen', language: 'english' })
  await speaker.gets('listening')
  await browser.post('/api/logout')
  await until(() => speaker.closed === 4401)
  await until(() => !alive(home.starts()[0].pid), 'Claude has ended')
  // The sound server goes after Claude, and only then its folder.
  await until(() => !existsSync(room(home.starts()[0])), 'its private folder is gone')
})
test('a second page is told that the first is speaking, and can once that is gone', async (t) => {
  const { browser, speaker } = await begin(t)
  speaker.tell({ type: 'listen', language: 'english' })
  await speaker.gets('listening')
  const other = await Speaker.open(browser)
  other.tell({ type: 'listen', language: 'english' })
  assert.match((await other.gets('problem')).why, /another page/)
  speaker.socket.close()
  await until(() => speaker.closed !== null)
  assert.match(await other.dictate(500), /english \d+ ms/)
})
test('bytes on the connection of the chat still end that', async (t) => {
  const { home, browser } = await begin(t)
  const one = Speaker.raw(home, (await browser.post('/api/sections/chat/ticket')).body.ticket, 'null', '/live/chat')
  await until(() => one.socket.readyState === WebSocket.OPEN)
  one.socket.send(speech(20))
  await until(() => one.closed !== null)
})
})

test('what a call plays keeps its speed and pitch, starts soon, loses no word to a bad connection, and is never far behind', () => {
  for (const rate of [16_000, 44_100, 48_000]) {
    let Speaker: any
    runInNewContext(readFileSync(new URL('../web/sound.js', import.meta.url), 'utf8'), { sampleRate: rate, Int16Array, AudioWorkletProcessor: class { port = {} }, registerProcessor: (name: string, made: any) => { if (name === 'speaker') Speaker = made } })
    const speaker = new Speaker()
    const played: number[] = []
    let due = 0
    const play = (ms: number) => { for (due += ms * rate / 1000; played.length < due;) { const out = new Float32Array(128); speaker.process([], [[out]]); played.push(...out) } }
    const piece = (n: number) => speaker.port.onmessage({ data: Int16Array.from({ length: 480 }, (_, i) => 9000 * Math.cos(2 * Math.PI * 440 * (n * 480 + i) / 24_000)).buffer })
    for (let n = 0; n < 50; n++) { piece(n); play(20) }
    play(200)
    const first = played.findIndex((one) => one !== 0)
    const last = played.findLastIndex((one) => one !== 0)
    const waves = played.filter((one, i) => i && one >= 0 && played[i - 1]! < 0).length
    assert.ok(first < rate * 0.1 && Math.abs((last - first) / rate - 1) < 0.02 && Math.abs(waves - 440) <= 6, `${rate}: from ${first} to ${last}, ${waves} waves`)
    // A heap at once, after the connection hung: only the end of it, and in a silence it catches up.
    played.length = due = 0
    for (let n = 0; n < 100; n++) piece(n)
    play(1000)
    assert.ok(played.findLastIndex((one) => one !== 0) < rate * 1.6)
    played.length = due = 0
    for (let n = 0; n < 50; n++) piece(n)
    for (let n = 0; n < 50; n++) { speaker.port.onmessage({ data: new Int16Array(480).buffer }); play(20) }
    piece(0)
    play(260)
    assert.ok(played.slice(rate * 1.02).some((one) => one !== 0))
    play(500)
    // In pieces of 400 ms, as over a poor telephone connection.
    played.length = due = 0
    for (let n = 0; n < 100; n++) { piece(n); if (n % 20 === 19) play(400) }
    play(1000)
    assert.ok(Math.abs(played.filter((one) => one !== 0).length / rate - 2) < 0.02, `${rate}: ${played.filter((one) => one !== 0).length / rate} s of 2`)
    // One short piece is played too.
    played.length = due = 0
    piece(0)
    play(200)
    assert.ok(played.some((one) => one !== 0))
  }
})
test('a microphone of any rate keeps its speed and pitch', async () => {
  for (const rate of [8000, 16_000, 22_050, 24_000, 44_100, 48_000, 96_000]) {
    let Sound: any
    const samples: number[] = []
    const given: any = { sampleRate: rate, Int16Array, AudioWorkletProcessor: class { port = { postMessage: ({ sound }: { sound: ArrayBuffer }) => samples.push(...new Int16Array(sound)) } }, registerProcessor: (name: string, made: any) => { if (name === 'sound') Sound = made } }
    runInNewContext(readFileSync(new URL('../web/sound.js', import.meta.url), 'utf8'), given)
    const sound = new Sound()
    for (let at = 0; at < rate; at += 128) sound.process([[Float32Array.from({ length: Math.min(128, rate - at) }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * (at + i) / rate))]])
    const waves = samples.filter((one, i) => i && one >= 0 && samples[i - 1]! < 0).length
    assert.ok(Math.abs(samples.length - 24_000) <= 480 && Math.abs(waves - 440) <= 10, `${rate}: ${samples.length} samples, ${waves} waves`)
  }
})

/** An apt with three packages, made here. `old`: the lists of the system are too old to download with. */
function fakeApt(t: TestContext, old: boolean) {
  const place = tempFolder(t)
  const files: Record<string, string[]> = {
    pulseaudio: ['usr/bin/pulseaudio', 'usr/bin/pactl', ...['null-sink', 'pipe-source', 'native-protocol-unix', 'video'].map((name) => `usr/lib/x86_64-linux-gnu/pulse-17/modules/module-${name}.so`), 'usr/lib/x86_64-linux-gnu/libneeded.so.1', 'usr/lib/x86_64-linux-gnu/libvideo.so.9'],
    'alsa-utils': ['usr/bin/arecord'], 'libasound2-plugins': ['usr/lib/x86_64-linux-gnu/alsa-lib/libasound_module_pcm_pulse.so'],
  }
  for (const [name, inside] of Object.entries(files)) {
    const root = join(place, name)
    for (const file of inside) { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), '#!/bin/sh\n', { mode: 0o755 }) }
    mkdirSync(join(root, 'DEBIAN'))
    writeFileSync(join(root, 'DEBIAN/control'), `Package: ${name}\nVersion: 1:1-1\nArchitecture: all\nMaintainer: x\nDescription: x\n`)
    execFileSync('dpkg-deb', ['--root-owner-group', '-b', root, join(place, `${name}.deb`)], { stdio: 'ignore' })
  }
  writeFileSync(join(place, 'version'), '1:1-1')
  const bin = join(place, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'apt-get'), `#!/bin/sh
PATH=/usr/bin:/bin
echo "$*" >> ${place}/asked
case "$*" in *Dir::State::Lists=*) own=1;; esac
case "$*" in
  *simulate*) for p in pulseaudio alsa-utils libasound2-plugins; do echo "Inst $p [1:0-9] ($(cat ${place}/version) Ubuntu [all])"; done;;
  *download*) ${old ? '[ "$own" ] || exit 100;' : ''} cp ${place}/*.deb .;;
esac
`, { mode: 0o755 })
  writeFileSync(join(bin, 'dpkg-deb'), '#!/bin/sh\nPATH=/usr/bin:/bin exec dpkg-deb "$@"\n', { mode: 0o755 })
  // Says of the first that it needs one library, and one of the system.
  writeFileSync(join(bin, 'ldd'), '#!/bin/sh\nprintf "%s:\\n\\tlibneeded.so.1 => ${1%bin/*}lib/x86_64-linux-gnu/libneeded.so.1 (0x00007f)\\n\\tlibc.so.6 => /lib/libc.so.6 (0x00007e)\\n" "$1"\n', { mode: 0o755 })
  return { place, bin }
}
const all = async () => true
for (const old of [false, true]) test(`the programs come from the system's supplier into our own folder${old ? ', also when its lists are old' : ''}`, async (t) => {
  const { place, bin } = fakeApt(t, old)
  const data = tempFolder(t)
  const programs = new SoundPrograms(data, { PATH: bin }, all)
  assert.equal(programs.find(), null)
  await Promise.all([programs.fetch(), programs.fetch()])
  const found = programs.find()
  assert.equal(found?.pulseaudio, join(data, 'sound-programs/usr/bin/pulseaudio'))
  assert.ok(found?.modules?.endsWith('pulse-17/modules'))
  // The lock stays: taking it away would let two in at once.
  assert.deepEqual(readdirSync(data).sort(), ['sound-programs', 'sound-programs.lock'])
  // Only what is used, not all that apt gave.
  const lib = join(data, 'sound-programs/usr/lib/x86_64-linux-gnu')
  assert.deepEqual([readdirSync(lib).sort(), readdirSync(found!.modules!).length], [['alsa-lib', 'libneeded.so.1', 'pulse-17'], 3])
  const asked = readFileSync(join(place, 'asked'), 'utf8').trim().split('\n')
  assert.equal(asked.filter((line) => line.endsWith(' update')).length, old ? 1 : 0)
  assert.match(asked.at(-1)!, /download alsa-utils=1:1-1 libasound2-plugins=1:1-1 pulseaudio=1:1-1$/)
})
test('an update gets them when they are missing or there are newer ones, and else nothing', async (t) => {
  const { place, bin } = fakeApt(t, false)
  const programs = new SoundPrograms(tempFolder(t), { PATH: bin }, all)
  const downloads = () => readFileSync(join(place, 'asked'), 'utf8').split('\n').filter((line) => line.includes('download')).length
  await programs.refresh()
  assert.ok(programs.find())
  await programs.refresh()
  assert.equal(downloads(), 1)
  writeFileSync(join(place, 'version'), '1:2-1')
  await programs.refresh()
  assert.equal(downloads(), 2)
  // Broken ones do not take the place of those that work.
  writeFileSync(join(place, 'version'), '1:3-1')
  const data = tempFolder(t)
  await new SoundPrograms(data, { PATH: bin }, all).refresh()
  writeFileSync(join(place, 'version'), '1:4-1')
  await assert.rejects(new SoundPrograms(data, { PATH: bin }, async () => false).refresh(), /do not work/)
  assert.ok(new SoundPrograms(data, { PATH: bin }).find())
})
test('when the smaller set does not work, all of it stays', async (t) => {
  const { bin } = fakeApt(t, false)
  const programs = new SoundPrograms(tempFolder(t), { PATH: bin }, async ({ pulseaudio }) => !pulseaudio.includes('/needed/'))
  await programs.fetch()
  assert.equal(readdirSync(programs.find()!.modules!).length, 4)
})
