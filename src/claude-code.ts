/**
 * Claude Code on this machine: which version, getting it, and whether home base still works with it.
 * It updates itself, so a new one can come at any moment. Home base never holds it back; it looks once
 * whether chat, dictation and calls still work with it, and says so if not.
 */
import { spawn, spawnSync } from 'node:child_process'
import { readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { claudeEnv, findClaude, homeOf, isSignedIn, type Env } from './claude.ts'
import { talk } from './claude-stream.ts'
import { Call } from './call.ts'
import { Trouble } from './claude-terminal.ts'
import { OwnFolders } from './own-folders.ts'
import { place } from './packages.ts'
import { Dictation } from './dictation.ts'
import type { Found, SoundPrograms } from './sound-programs.ts'
import { records, SoundRoom } from './sound-room.ts'
import type { Store } from './store.ts'
import type { Surroundings } from './terminal.ts'
import { shorten } from './tool-words.ts'

/** The first one that says what it is doing, which the text box needs. */
const OLDEST = '2.1.295'
const INSTALLER = 'https://claude.ai/install.sh'
export const installerCommand = `curl -fsSL ${INSTALLER} | bash`

/** Null when it does not run. */
export function versionOf(file: string, env: Env): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn(file, ['--version'], { env: claudeEnv(env), stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, cwd: homeOf(env) })
    let said = ''
    child.stdout.on('data', (data) => { said += data })
    child.on('error', () => done(null)).on('close', (code) => done(code === 0 ? /^\d+\.\d+\.\d+/.exec(said)?.[0] ?? null : null))
  })
}
export function tooOld(version: string): boolean {
  const [have, need] = [version, OLDEST].map((each) => each.split('.').map(Number)) as [number[], number[]]
  const at = need.findIndex((part, i) => part !== have[i])
  return at >= 0 && have[at]! < need[at]!
}

/** With Anthropic's own installer, for this account only. Says what went wrong, or null. */
export function getClaude(env: Env): string | null {
  // First all of it, and only then run it.
  const { status } = spawnSync('bash', ['-c', `{ script=$(curl -fsSL ${INSTALLER}) || script=$(wget -qO- ${INSTALLER}); } && [ -n "$script" ] && printf '%s\\n' "$script" | bash`],
    { stdio: ['ignore', 2, 2], env: claudeEnv(env), cwd: homeOf(env) })
  return status === 0 && findClaude(env) ? null : `Claude Code could not be installed. To try by hand:  ${installerCommand}`
}

/** With its own command. One that does not run afterwards makes place for the one from before. Gives what there is to say, or null. */
export async function updateClaude(env: Env): Promise<string | null> {
  const file = findClaude(env)!
  const link = join(homeOf(env), '.local/bin/claude')
  const before = (() => { try { return readlinkSync(link) } catch { return null } })()
  const was = await versionOf(file, env)
  const { status, stdout, stderr } = spawnSync(file, ['update'], { env: claudeEnv(env), cwd: homeOf(env), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10 * 60_000 })
  const now = await versionOf(file, env)
  if (now === null && was !== null && file === link && before) {
    const back = `${link}.home-base`
    rmSync(back, { force: true })
    symlinkSync(before, back)
    renameSync(back, link)
    return `The newest Claude Code does not run here, so ${was} is back.`
  }
  // Installed by the system, for example: then the system updates it.
  if (status !== 0) return `Claude Code was not updated${was ? ` and stays at ${was}` : ''}. It says: ${`${stdout ?? ''}${stderr ?? ''}`.trim().split('\n').pop() || 'nothing'}`
  return now === was ? null : `Claude Code went from ${was ?? 'one that did not run'} to ${now}.`
}

/** What does not work with this version: null when all is well, undefined when that could not be seen. */
type Seen = string | null | undefined
type What = 'chat' | 'voice' | 'call'
type Notes = { version: string; at: number; worked: Partial<Record<What, string>> } & Partial<Record<What, Seen>>
const NOTES = 'claude-check'
export const SOUND_WORKED = 'sound-worked'
const notes = (store: Store): Notes | null => JSON.parse(store.note(NOTES) ?? 'null')

/** `back`: the command that goes back to the last one that worked. */
export interface Broken { says: string; back?: string }
export function broken(store: Store): Partial<Record<What, Broken>> {
  const last = notes(store)
  const say = (what: What, name: string, rest: string) => {
    if (!last?.[what]) return {}
    const worked = last.worked[what]
    return { [what]: { says: `${name} does not work with Claude Code ${last.version}. ${last[what]!.replace(/[^.!?]$/, '$&.')} ${rest}`, ...(worked && { back: `claude install ${worked}` }) } }
  }
  const goesOn = last?.chat ? '' : 'The chat goes on as usual.'
  return { ...say('chat', 'The chat', 'The terminal is still there.'), ...say('voice', 'Dictating', goesOn), ...say('call', 'Calling', goesOn) }
}
/** For on the page, or null: the chat, and what worked before. What else never did, for example with this subscription, only `health` says. */
export const brokenWords = (store: Store): string | null => Object.entries(broken(store)).filter(([what, { back }]) => back || what === 'chat')
  .map(([, { says, back }]) => says.trim() + (back ? ` To go back to the last one that worked, on the machine that runs home base: ${back}` : '')).join(' ') || null

/** Milliseconds. Long enough to see whether it goes on listening, or stops by itself. */
const SILENCE = 1500
const ROUND = 10 * 60_000
/**
 * Hours in which dictating and calling are tried, in the time zone of this machine. A call of ours may disturb one of
 * the person, and one in their own terminal or on another machine cannot be seen from here.
 */
const NIGHT = [3, 5] as const
/** Something else can have been wrong at that moment, such as the internet. */
const AGAIN = 60 * 60_000
/** On a busy machine something can take too long once. */
const twice = async (look: () => Promise<Seen>): Promise<Seen> => {
  const first = await look()
  return first ? look() : first
}

/** Runs along with home base while the chat is on. */
export class ClaudeCheck {
  #store: Store
  #programs: SoundPrograms
  #surroundings: Surroundings
  #timer: NodeJS.Timeout | undefined
  #file = ''
  #end: () => unknown = () => {}
  #closed = false
  #busy: Promise<void> = Promise.resolve()
  #atNight: () => boolean

  constructor(store: Store, programs: SoundPrograms, given: Omit<Surroundings, 'own'>,
    atNight = () => {
      // A second home base uses the same account of Claude, where the first tries it already.
      if (place !== null) return false
      const hour = new Date().getHours()
      return hour >= NIGHT[0] && hour < NIGHT[1]
    }) {
    this.#store = store
    this.#atNight = atNight
    this.#programs = programs
    this.#surroundings = { ...given, own: new OwnFolders(store, given.env) }
  }

  start(first = true): void {
    this.#busy = this.#round(first).catch((error) => { if (!this.#closed) console.error('Looking whether Claude still works failed:', error) }).then(() => {
      if (!this.#closed) this.#timer = setTimeout(() => this.start(false), ROUND).unref()
    })
  }

  async #round(first: boolean): Promise<void> {
    if (first) await this.#sound()
    const { env } = this.#surroundings
    const file = findClaude(env)
    if (!file || this.#closed) return
    // Asking its version means starting it, so only when the file is another one.
    const { mtimeMs, size } = statSync(file)
    const same = `${realpathSync(file)} ${mtimeMs} ${size}`
    const last = notes(this.#store)
    const late = !last || Date.now() - last.at > AGAIN
    const wrong = Boolean(last?.chat || last?.voice || last?.call)
    const unheard = last?.voice === undefined || last.call === undefined
    if (!first && same === this.#file && !(wrong && late) && !(unheard && this.#atNight())) return
    const version = await versionOf(file, env)
    if (!version || this.#closed) return
    this.#file = same
    if (last?.version === version && last.chat === null && last.voice === null && last.call === null) return
    const known = last?.version === version ? last : null
    const chat = known?.chat === null ? null : await twice(() => this.#chat(file))
    // By day what was seen of this version stays, and a new one has not been looked at yet.
    const voice = await this.#hears(known?.voice, late, () => this.#voice(file))
    const call = await this.#hears(known?.call, late, () => this.#call(file))
    if (this.#closed) return
    this.#store.setNote(NOTES, JSON.stringify({
      version, chat, voice, call, at: Date.now(),
      worked: { ...last?.worked, ...(chat === null && { chat: version }), ...(voice === null && { voice: version }), ...(call === null && { call: version }) },
    } satisfies Notes))
    const words = brokenWords(this.#store)
    if (words) console.log(words)
  }

  /** Only at night, and one that failed not each round. */
  async #hears(before: Seen, late: boolean, look: () => Promise<Seen>): Promise<Seen> {
    if (this.#closed || before === null || !this.#atNight() || (before && !late)) return before
    const now = await twice(look)
    return now === undefined ? before : now
  }

  /** What worked before and does not after an upgrade of the system is fetched again. */
  async #sound(): Promise<void> {
    const found = this.#programs.find()
    if (found && await records(found)) return this.#store.setNote(SOUND_WORKED, 'yes')
    if (this.#closed || !this.#store.note(SOUND_WORKED)) return
    console.log('The sound programs do not work any more. Getting them again.')
    await this.#programs.fetch().catch((error) => { console.log((error as Error).message) })
  }

  /** It starts and answers. Nothing is said to it, so this uses nothing of the subscription. */
  async #chat(file: string): Promise<Seen> {
    const { env, umask } = this.#surroundings
    const folder = this.#folder()
    const { promise: gone, resolve } = Promise.withResolvers<string>()
    const talking = talk({ file, folder, env: claudeEnv(env), umask, goOn: null, reads: folder, never: join(folder, 'nothing'), told: '' }, () => {}, resolve)
    this.#end = () => talking.stop()
    const answer = await Promise.race([talking.started, wait(60_000, undefined, { ref: false })])
    talking.stop()
    const last = await gone
    if (answer) return null
    if (await isSignedIn(file, env) === false) return undefined
    return answer === null ? `It says: ${shorten(last.split('\n').pop()!, 500) || 'nothing'}` : 'It gives no answer.'
  }

  /** It listens to a moment of silence. */
  #voice(file: string): Promise<Seen> {
    return this.#speaks(file, (programs) => new Dictation(file, this.#folder(), 'english', programs, this.#surroundings), async (dictation, trusts) => {
      await dictation.ready(trusts)
      await dictation.listen()
      dictation.hear(Buffer.alloc(48 * SILENCE))
      const heard = await dictation.hearsUntil(wait(SILENCE))
      await dictation.finish()
      return heard ? null : 'It stops listening by itself.'
    })
  }
  /** It takes a call, in a conversation of its own, and we hang up before anything is said. */
  #call(file: string): Promise<Seen> {
    const about = { file, folder: this.#folder(), goOn: null, language: 'english', model: '', effort: '', mode: '', before: '', reads: this.#folder(), never: join(this.#folder(), 'nothing'), told: '', env: {} } as const
    return this.#speaks(file, (programs) => new Call(about, programs, this.#surroundings, { state() {}, sound() {}, said() {}, heard() {}, refused() {}, missed() {}, over() {} }), async (call, trusts) => {
      await call.start(trusts)
      return null
    })
  }
  /** When the folder is not as home base made it, Claude's question about it is for the person. Before they answered, this cannot be seen. */
  async #speaks<T extends { close(): Promise<void> }>(file: string, make: (programs: Found) => T, tries: (made: T, trusts: () => Promise<boolean>) => Promise<Seen>): Promise<Seen> {
    const programs = this.#programs.find()
    if (!programs || await isSignedIn(file, this.#surroundings.env) !== true || this.#closed) return undefined
    // Not while the person dictates or calls.
    while (SoundRoom.open.size && !this.#closed) await wait(500)
    if (this.#closed || !this.#atNight()) return undefined
    const made = make(programs)
    this.#end = () => made.close()
    let asked = false
    // The person comes first. Then this has seen nothing.
    let gaveWay = false
    const watch = setInterval(() => {
      if (gaveWay || SoundRoom.open.size < 2) return
      gaveWay = true
      void made.close()
    }, 50)
    try {
      const seen = await tries(made, async () => { asked = true; return false })
      return gaveWay ? undefined : seen
    } catch (error) {
      if (!(error instanceof Trouble)) throw error
      return asked || gaveWay ? undefined : error.message
    } finally {
      clearInterval(watch)
      await made.close()
    }
  }
  /** Ours and empty. */
  #folder(): string {
    const { own } = this.#surroundings
    own.make(own.dictation)
    return own.dictation
  }

  async close(): Promise<void> {
    this.#closed = true
    clearTimeout(this.#timer)
    await this.#end()
    await this.#busy
  }
}
