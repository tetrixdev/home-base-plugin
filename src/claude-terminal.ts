/**
 * Claude Code in a terminal that nobody looks at, with a microphone and a speaker that are not
 * real: for what it can only do there, which is hearing and speaking. It runs unchanged.
 */
import { delimiter } from 'node:path'
import { claudeEnv } from './claude.ts'
import { chosen, trustOwn } from './own-folders.ts'
import { startInTerminal, type Running } from './pty.ts'
import type { Doing } from './status.ts'
import { Screen } from './screen.ts'
import type { Found } from './sound-programs.ts'
import { SoundRoom } from './sound-room.ts'
import type { Surroundings } from './terminal.ts'
import { visible } from './tool-words.ts'

export type Language = 'dutch' | 'english'
const SIZE = { cols: 120, rows: 40 }
/** Where one types, between two lines from the very left. What stands in the conversation never begins there. */
const BOX = /^─{20,}.*\n❯[^]*?\n─{20,}.*$/m
/** To the right, just above the box: about now, and it stays there. */
const ASIDE = /^ {60}/

/** What went wrong, in words for the person. `offer`: what they can do about it here. */
export class Trouble extends Error {
  offer: 'fetch' | 'terminal' | undefined
  constructor(words: string, offer?: 'fetch' | 'terminal') {
    super(words)
    this.offer = offer
  }
}
export interface Program { file: string; args: string[]; folder: string; env?: Record<string, string>; surroundings: Surroundings }

export class ClaudeTerminal {
  readonly room: SoundRoom
  ended = false
  /** What Claude Code says itself that it is doing. */
  doing: Doing = 'unknown'
  #screen: Screen
  #running: Running | null = null
  #ending: () => void
  #exited = Promise.withResolvers<void>()
  /** The lines above the box when the last command went in. */
  #before: string[] = []

  /** `soundStops`: it hears and says nothing any more. Without that it ends then. */
  constructor(programs: Found, ending: () => void, soundStops = () => void this.close()) {
    this.room = new SoundRoom(programs, soundStops)
    this.#ending = ending
    this.#screen = new Screen(SIZE, (answer) => this.#running?.write(answer), (doing) => { this.doing = doing })
  }

  /** Until it stands ready. Whether it may trust the folder is asked of the person, unless home base made it. */
  async start({ file, args, folder, env, surroundings }: Program, trusts: (folder: string) => Promise<boolean>): Promise<void> {
    await this.room.open()
    if (this.ended) throw new Trouble('Claude stopped before it was ready. Try again.')
    // Both: the room's has the sound programs that we got ourselves.
    const PATH = [env?.PATH, this.room.env.PATH].filter(Boolean).join(delimiter)
    this.#running = startInTerminal({ file, args, folder, env: { ...claudeEnv(surroundings.env), ...this.room.env, ...env, PATH }, umask: surroundings.umask, ...SIZE },
      (data) => this.#screen.write(data, () => {}), () => { this.#exited.resolve(); void this.close() })
    let tried = false
    for (;;) {
      const shown = await this.#still(30_000)
      // Its own questions come before the box, and before the conversation, in which the same words can stand.
      if (BOX.test(shown)) return
      if (/select login method|paste code here/i.test(shown)) throw new Trouble('Claude is not signed in. Do that in the terminal first, and press again.', 'terminal')
      if (/trust/i.test(shown) && /❯.*\b(yes|no)\b/i.test(shown)) {
        if (!tried) {
          const said = await trustOwn(surroundings.own, folder, { shown: this.shown, write: (keys) => this.write(keys), goesOn: () => !this.ended })
          tried = said !== 'elsewhere'
          if (said === 'yes') continue
          if (tried) throw new Trouble('Claude did not take the answer. Try again.')
        }
        // It can be about more than the folder: the whole repository around it.
        if (!await trusts(chosen(shown, folder) ? folder : /^[\s│]*(\/.*?)\s*$/m.exec(shown)?.[1] ?? folder)) throw new Trouble('Without that, Claude does not listen here.')
        // One key at a time, and the next only when the screen shows what it did. "No" can be the one that is chosen beforehand.
        const type = async (keys: string) => {
          const before = await this.shown()
          this.write(keys)
          await this.until(async () => await this.shown() !== before, 20_000, 'Claude did not take the answer. Try again.')
        }
        for (let i = 0; !/❯.*\byes\b/i.test(await this.shown()); i++) {
          if (i > 3) throw new Trouble('Claude did not take the answer. Try again.')
          await type('\x1b[B')
        }
        await type('\r')
      } else if (/❯|Enter to/i.test(shown)) throw new Trouble('Claude wants to ask you something first. Start it once in the terminal and answer it there, and press again.', 'terminal')
    }
  }
  write(keys: string): void {
    this.#running?.write(keys)
  }
  /** As a person types it: Enter only once the words are there, or it counts as pasted along with them. */
  async command(words: string): Promise<void> {
    const times = async () => (await this.shown()).split(words).length
    const before = await times()
    this.#before = (await this.parts()).above
    this.write(words)
    await this.until(async () => await times() > before, 5000, 'Claude did not take what was typed. Try again.')
    await this.pause(200)
    await this.#enter()
  }
  /** Only into the box: when a question of Claude came up meanwhile, it would be an answer to that. */
  async #enter(): Promise<void> {
    if ((await this.parts()).asks) throw new Trouble('Claude asks something now, so this was not sent. Try again.')
    this.write('\r')
  }
  /** Text that goes in as a whole and is sent as a message. Nothing in it can count as a key. */
  async message(text: string): Promise<void> {
    const before = await this.shown()
    // An @ with a path behind it would be read and sent along, also without tools.
    this.write(`\x1b[200~${visible(text).replaceAll('@', '＠')}\x1b[201~`)
    await this.until(async () => await this.shown() !== before, 5000, 'Claude did not take what was typed. Try again.')
    await this.pause(500)
    await this.#enter()
  }
  shown = async (): Promise<string> => await this.#screen.text() ?? ''
  /**
   * The conversation and what Claude Code says in it, and below the box what it is doing. While it asks
   * something there is no box (`asks`); then its last line is still about what it is doing.
   */
  async parts(): Promise<{ above: string[]; below: string; asks: boolean }> {
    const shown = await this.shown()
    const box = BOX.exec(shown)
    const above = shown.slice(0, box?.index).split('\n').map((line) => line.trimEnd()).filter((line) => line && !ASIDE.test(line))
    return { above, below: box ? shown.slice(box.index + box[0].length) : shown.trimEnd().split('\n').pop() ?? '', asks: !box }
  }
  /** What came above the box since the last command. Older lines can have moved off the screen. */
  async news(): Promise<string[]> {
    const { above } = await this.parts()
    const old = this.#before
    const gone = old.findIndex((_, i) => old.slice(i).every((line, j) => above[j] === line))
    return gone < 0 ? above : above.slice(old.length - gone)
  }
  /** What it shows, once that no longer changes. */
  async #still(patience: number): Promise<string> {
    let shown = ''
    let since = performance.now()
    await this.until(async () => {
      const now = await this.shown()
      if (now !== shown || !now.trim()) { shown = now; since = performance.now() }
      return performance.now() - since > 500
    }, patience, 'Claude did not get ready. Try again.')
    return shown
  }
  pause = (ms: number) => new Promise((next) => setTimeout(next, ms))
  async until(check: () => boolean | Promise<boolean>, ms: number, otherwise: string): Promise<void> {
    for (const end = performance.now() + ms; ;) {
      if (this.ended) throw new Trouble('Claude stopped while it was listening. Try again.')
      if (await check()) return
      if (performance.now() > end) throw new Trouble(otherwise)
      await this.pause(20)
    }
  }

  /** Resolves when nothing of it is left, so that another Claude can take over. */
  async close(): Promise<void> {
    if (!this.ended) {
      this.ended = true
      if (this.#running) this.#running.stop()
      else this.#exited.resolve()
      this.#screen.dispose()
      this.room.close()
      this.#ending()
    }
    await Promise.all([this.#exited.promise, this.room.gone])
  }
}
