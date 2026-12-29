/**
 * A sound server for one program, with a microphone and a speaker that are not real: what the
 * browser hears goes in at the microphone. It opens no real device and has nothing to do with the
 * person's own sound server. The sound only passes through memory.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { closeSync, constants, existsSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Found } from './sound-programs.ts'

/** Samples a second, 16 bit, one channel: also what the page sends. */
export const RATE = 24_000
export const BYTES_PER_MS = RATE * 2 / 1000
/** After this long without speech, silence takes its place. A microphone never stops. */
const GAP = 60
/**
 * The most that is on its way to who records; the rest waits here. The sound server can stand still for seconds on a busy
 * computer. The pipe then takes a second or much less, and what did not fit in it was lost without a word.
 */
const ON_ITS_WAY = 400
/** What waited goes this much faster than it was said, so that it catches up. All at once can be too much for a recorder. */
const FASTER = 2
/** What may wait here. More, and the oldest is lost. */
const MOST_WAITING = 2 * 60_000
/** After this long it does not go on any more. */
const STILL = 30_000

export class SoundRoom {
  /** Those in use, by anyone here. */
  static readonly open = new Set<SoundRoom>()
  /** Private: whoever gets in here can listen along. The name of a socket may not be long, so not in the data folder. */
  readonly folder = mkdtempSync(join(tmpdir(), 'home-base-sound-'))
  /** For the program that is to use it, on top of its own surroundings. */
  readonly env: Record<string, string>
  /** Those that record now, by the sound server's own numbers. Claude's first can be there beside its second for a moment. */
  #recorders = new Set<string>()
  /** How many there have been, and when one last came or went. */
  recorders = 0
  changed = 0
  closed = false
  /** Once all of it has gone. */
  gone: Promise<unknown> = Promise.resolve()
  #programs: Found
  #children: { child: ChildProcess; ended: Promise<unknown> }[] = []
  #microphone: number | null = null
  #fill: NodeJS.Timeout | undefined
  /** Until when the microphone has sound. */
  #until = 0
  /** Speech that is not in the microphone yet. */
  #waiting: Buffer[] = []
  #size = 0
  /** When it was last seen to, for how much may go in now. */
  #passedAt = 0
  /** Bytes that went in, up to where in them there is speech, and what came out: that goes to all who record at the same moment. */
  #given = 0
  #spoken = 0
  #came = 0
  /** When something last came out, or nothing was on its way. */
  #movedAt = 0
  /** How often speech was lost here, because it stood still for too long. */
  lost = 0

  #stopped = false
  #stops: () => void

  /** `stops`: there will be no more sound, though nobody closed it. It still has to be closed; without `stops` it does that itself. */
  constructor(programs: Found, stops?: () => void) {
    SoundRoom.open.add(this)
    this.#stops = stops ?? (() => this.close())
    this.#programs = programs
    this.env = { ...programs.env, PULSE_SERVER: `unix:${this.#at('native')}`, ALSA_CONFIG_PATH: this.#at('asound.conf') }
  }
  /** Whether a program is recording. */
  get recording(): boolean {
    return this.#recorders.size > 0
  }
  #at = (name: string) => join(this.folder, name)

  async open(): Promise<void> {
    const { pulseaudio, pactl, modules, alsa } = this.#programs
    // The microphone is a pipe: what is written there is heard at once. A sound player in front of a second
    // speaker fell further and further behind. norewinds: without it the speaker works up to 2 s ahead.
    // The socket comes last: when it is there, everything is.
    writeFileSync(this.#at('pulse.pa'), `load-module module-null-sink sink_name=speaker rate=48000 channels=1 norewinds=1
load-module module-pipe-source source_name=microphone file=${this.#at('microphone')} rate=${RATE} format=s16le channels=1
set-default-sink speaker
set-default-source microphone
load-module module-native-protocol-unix socket=${this.#at('native')} auth-anonymous=1
`)
    // What asks ALSA for "the" microphone gets this one.
    const pulse = `{ type pulse\n  server "unix:${this.#at('native')}" }`
    writeFileSync(this.#at('asound.conf'), `${alsa ? `<${alsa}>\n` : ''}pcm.!default ${pulse}\nctl.!default ${pulse}\n`)
    const env = { ...this.env, HOME: this.folder, LC_ALL: 'C', XDG_RUNTIME_DIR: this.folder, PULSE_RUNTIME_PATH: this.folder, PULSE_STATE_PATH: this.folder, PULSE_COOKIE: this.#at('cookie') }
    // -n: without the system's settings, which look for real devices. setpriv: it ends with home base, also after a crash.
    this.#start('setpriv', ['--pdeathsig', 'TERM', pulseaudio, '-n', '--daemonize=no', '--use-pid-file=no', '--exit-idle-time=-1', '--disable-shm=yes', '--log-target=stderr', '--log-level=error',
      ...(modules ? [`--dl-search-path=${modules}`] : []), '-F', this.#at('pulse.pa')], env)
    for (let i = 0; !existsSync(this.#at('native')); i++) {
      if (this.#stopped || i > 250) throw new Error('The private sound server did not start')
      await new Promise((next) => setTimeout(next, 20))
    }
    let ours = ''
    let said = ''
    this.#start('setpriv', ['--pdeathsig', 'TERM', pactl, 'subscribe'], env).stdout!.on('data', (data) => {
      const lines = (said + data).split('\n')
      said = lines.pop()!
      for (const line of lines) {
        const [, what, which] = /^Event '(new|remove)' on source-output #(\d+)/.exec(line) ?? []
        if (!what) continue
        // Until ours is known there is no other.
        if (!ours || which === ours) continue
        this.changed = performance.now()
        if (what === 'new') { this.#recorders.add(which!); this.recorders++ }
        else this.#recorders.delete(which!)
      }
    })
    // A recorder of our own tells how far the microphone is. From when it is there nothing passes it by, so before anything goes in.
    this.#record('microphone', (sound) => {
      this.#came += sound.length
      this.#movedAt = performance.now()
    })
    for (const end = performance.now() + 5000; !ours;) {
      if (this.#stopped || performance.now() > end) throw new Error('The private microphone did not start')
      ours = /^\d+/.exec(await answerOf(pactl, ['list', 'short', 'source-outputs'], env))?.[0] ?? ''
      if (!ours) await new Promise((next) => setTimeout(next, 20))
    }
    if (this.#stopped) throw new Error('The private sound server stopped')
    this.#microphone = openSync(this.#at('microphone'), constants.O_WRONLY | constants.O_NONBLOCK)
    this.#until = this.#passedAt = this.#movedAt = performance.now()
    this.#fill = setInterval(() => this.#pass(), 20)
  }
  #start(file: string, args: string[], env: Record<string, string>): ChildProcess {
    const child = spawn(file, args, { cwd: this.folder, env, stdio: ['ignore', 'pipe', 'ignore'] })
    const ended = new Promise<void>((done) => child.on('error', () => done()).on('exit', () => done()))
    void ended.then(() => this.#stop())
    this.#children.push({ child, ended })
    return child
  }

  #stop(): void {
    if (this.#stopped) return
    this.#stopped = true
    clearInterval(this.#fill)
    if (this.#microphone !== null) closeSync(this.#microphone)
    this.#microphone = null
    if (!this.closed) this.#stops()
  }
  /** Into the microphone, as soon as it takes it. */
  say(sound: Buffer): void {
    if (this.#microphone === null) return
    this.#waiting.push(sound)
    this.#size += sound.length
    if (this.#size > MOST_WAITING * BYTES_PER_MS) {
      this.lost++
      while (this.#size > MOST_WAITING * BYTES_PER_MS) this.#size -= this.#waiting.shift()!.length
    }
    this.#pass()
  }
  /** What was said and is still waiting is not wanted any more. */
  forget(): void {
    this.#waiting = []
    this.#size = 0
  }
  /** Milliseconds of speech that wait here. */
  get waits(): number {
    return this.#size / BYTES_PER_MS
  }
  /** Milliseconds of sound beyond what a real microphone would have given by now. While it stands still this does not grow. */
  get ahead(): number {
    return this.#until + this.waits - performance.now()
  }
  /** All that was said has come out at the other end. */
  get heard(): boolean {
    return !this.#size && this.#came >= this.#spoken
  }
  #pass(): void {
    if (this.#microphone === null) return
    const now = performance.now()
    const free = ON_ITS_WAY - (this.#given - this.#came) / BYTES_PER_MS
    // Or home base stood still itself, and has not seen yet what came out.
    if (this.#given === this.#came || now - this.#passedAt > 1000) this.#movedAt = now
    if (now - this.#movedAt > STILL) return this.#stop()
    let most = 2 * Math.floor(Math.min(free, (now - this.#passedAt) * FASTER) * BYTES_PER_MS / 2)
    while (this.#waiting.length && most > 0) {
      const sound = this.#waiting[0]!
      const took = this.#put(sound.subarray(0, most))
      if (!took) break
      this.#size -= took
      this.#spoken = this.#given
      most -= took
      if (took < sound.length) this.#waiting[0] = sound.subarray(took)
      else this.#waiting.shift()
    }
    const behind = Math.min(now - this.#until, free)
    if (!this.#size && behind > GAP) this.#put(Buffer.alloc(2 * Math.floor(behind * BYTES_PER_MS / 2)))
    this.#passedAt = now
  }
  /** Gives how much of it went in. */
  #put(sound: Buffer): number {
    let took = 0
    try { took = writeSync(this.#microphone!, sound) } catch { /* It is full. The rest waits. */ }
    this.#given += took
    this.#until += took / BYTES_PER_MS
    return took
  }
  /** What the speaker plays, while it plays it. Silence is not worth telling. */
  listen(heard: (sound: Buffer) => void): void {
    this.#record('speaker.monitor', (sound) => { if (sound.some((byte) => byte !== 0)) heard(sound) })
  }
  #record(source: string, heard: (sound: Buffer) => void): void {
    this.#start('setpriv', ['--pdeathsig', 'TERM', this.#programs.pactl.replace(/pactl$/, 'pacat'), '-r', '-d', source, '--raw', '--format=s16le', `--rate=${RATE}`, '--channels=1', '--latency-msec=20'], this.env)
      .stdout!.on('data', heard)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    SoundRoom.open.delete(this)
    this.#recorders.clear()
    this.#stop()
    // Until its end the sound server can still make a file.
    this.gone = Promise.all(this.#children.map(async ({ child, ended }) => {
      child.kill()
      const force = setTimeout(() => child.kill('SIGKILL'), 2000)
      await ended
      clearTimeout(force)
    })).then(() => rmSync(this.folder, { recursive: true, force: true }))
  }
}

/** What a program prints. Empty when it fails. */
const answerOf = (file: string, args: string[], env: Record<string, string>) => new Promise<string>((done) => {
  execFile(file, args, { env, timeout: 1000 }, (error, said) => done(error ? '' : said))
})

/** Whether arecord hears the microphone of such a room, tried for real. */
export async function records(programs: Found): Promise<boolean> {
  const room = new SoundRoom(programs)
  try {
    await room.open()
    const recorder = spawn('arecord', ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '16000', '-c', '1'], { env: room.env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
    return await new Promise<boolean>((done) => {
      const sound = Buffer.alloc(20 * BYTES_PER_MS)
      for (let i = 0; i < sound.length; i += 2) sound.writeInt16LE(i % 96 < 48 ? 12_000 : -12_000, i)
      const speaks = setInterval(() => room.say(sound), 20)
      const end = (heard: boolean) => { clearInterval(speaks); recorder.kill(); done(heard) }
      recorder.stdout.on('data', (data: Buffer) => { for (let i = 0; i + 1 < data.length; i += 2) if (Math.abs(data.readInt16LE(i)) > 3000) return end(true) })
      recorder.on('error', () => end(false)).on('exit', () => end(false))
    })
  } catch {
    return false
  } finally {
    room.close()
    await room.gone
  }
}
