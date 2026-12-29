/**
 * Dictation by Claude Code itself, used as a person would: the space bar is held while they speak,
 * and the words are taken out of its box. Nothing is ever sent to Claude as a message.
 * It runs unchanged, in a folder of its own, without tools, and the person's settings stay as they are.
 */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ClaudeTerminal, Trouble, type Language } from './claude-terminal.ts'
import type { Found } from './sound-programs.ts'
import type { Surroundings } from './terminal.ts'

const KEY_REPEAT = 40
/** What Claude Code says when it cannot, from its documentation. */
const CANNOT = /voice (mode|input)|\/voice (needs|isn.t)|microphone/i
const NOTHING_HEARD = /No (speech|audio) detected/i
/** Its own line above the box, far to the right. The same words can also be dictated. */
const STILL_AT_IT = /^\s{20,}(listening|transcribing)…\s*$/im
/** A recorder loses what it hears in its first moment, so that is silence. And at its first press Claude takes a second one instead. */
const LEAD_IN = 300
/** Claude does not record for this long, so it has stopped by itself. */
const SILENT = 300

export class Dictation {
  readonly language: Language
  #claude: ClaudeTerminal
  #folder: string
  #file: string
  #surroundings: Surroundings
  #ready = false
  #keys: NodeJS.Timeout | undefined
  /** Speech that Claude has not heard yet, from before it was listening. */
  #waiting: Buffer[] = []
  #listens = false
  #recorders = 0
  #lost = 0
  /** It no longer recorded when we let go of the space bar. */
  #left = false
  /** What stood on the screen before it was asked to listen, so none of that is an answer. */
  #before = new Set<string>()

  /** `folder` is ours and empty: Claude has nothing to read there. */
  constructor(file: string, folder: string, language: Language, programs: Found, surroundings: Surroundings) {
    this.language = language
    this.#file = file
    this.#folder = folder
    this.#surroundings = surroundings
    this.#claude = new ClaudeTerminal(programs, () => this.#quiet())
  }
  get ended() { return this.#claude.ended }
  get #text() { return join(this.#claude.room.folder, 'text') }

  /** Until Claude Code stands ready. Whether it may trust the folder is asked of the person. */
  async ready(trusts: (folder: string) => Promise<boolean>): Promise<void> {
    if (this.#ready) return
    this.#surroundings.own.make(this.#folder)
    const editor = fileURLToPath(new URL('./take-text.sh', import.meta.url))
    const settings = { language: this.language, voice: { enabled: true, mode: 'hold', autoSubmit: false }, disableAllHooks: true }
    await this.#claude.start({
      file: this.#file, args: ['--settings', JSON.stringify(settings), '--strict-mcp-config', '--tools', ''], folder: this.#folder,
      env: { EDITOR: editor, VISUAL: editor, HOME_BASE_TEXT: this.#text }, surroundings: this.#surroundings,
    }, trusts)
    this.#ready = true
  }

  hear(sound: Buffer): void {
    if (this.#listens) this.#claude.room.say(sound)
    else this.#waiting.push(sound)
  }
  /** Until Claude records. What was said before that, it hears after all, a little faster than it was said. */
  async listen(): Promise<void> {
    this.#before = new Set((await this.#claude.shown()).split('\n'))
    this.#keys = setInterval(() => this.#claude.write(' '), KEY_REPEAT)
    await this.#claude.until(async () => {
      const { recording, changed } = this.#claude.room
      if (recording) return performance.now() - changed >= LEAD_IN
      this.#complain(await this.#claude.shown())
      return false
    }, 8000, 'Claude did not start listening. Try again.')
    this.#recorders = this.#claude.room.recorders
    this.#lost = this.#claude.room.lost
    this.#left = false
    this.#listens = true
    for (const sound of this.#waiting.splice(0)) this.#claude.room.say(sound)
  }
  /** Until the person is done. False: Claude stopped listening before that, and what it did not hear is lost. */
  async hearsUntil(said: Promise<void>): Promise<boolean> {
    let done = false
    void said.then(() => { done = true })
    let heard = performance.now()
    await this.#claude.until(() => {
      if (this.#claude.room.recording) heard = performance.now()
      return done || performance.now() - heard > SILENT
    }, Infinity, '')
    if (!done) {
      // The person can still be speaking.
      this.#listens = false
      this.#claude.room.forget()
    }
    return done
  }
  /** Claude began anew while the person spoke, so between two recorders something can be lost. Or the sound stood still for too long, or it left just before the end. */
  get missed(): boolean {
    const { recorders, lost } = this.#claude.room
    return recorders !== this.#recorders || lost !== this.#lost || this.#left
  }
  /** The words, once all has been heard. Empty when there were none. */
  async finish(): Promise<string> {
    // Also what still waits because the sound server stood still.
    await this.#claude.until(() => this.#claude.room.heard, 5 * 60_000, 'Claude could not keep up. Try again.')
    await this.#claude.pause(100)
    this.#listens = false
    this.#left = !this.#claude.room.recording
    clearInterval(this.#keys)
    await this.#claude.until(() => !this.#claude.room.recording, 5000, 'Claude did not stop listening. Try again.')
    let shown = ''
    await this.#claude.until(async () => !STILL_AT_IT.test(shown = await this.#claude.shown()), 15_000, 'Claude did not finish writing it down. Try again.')
    const words = await this.#take()
    if (!words) this.#complain(shown)
    return words
  }
  /** Ctrl+G: what stands in the box goes to "the editor". */
  async #take(): Promise<string> {
    rmSync(this.#text, { force: true })
    this.#claude.write('\x07')
    let words = ''
    await this.#claude.until(() => {
      try { words = readFileSync(this.#text, 'utf8'); return true } catch { return false }
    }, 6000, 'Claude did not give the text. Try again.')
    rmSync(this.#text, { force: true })
    return words.trim()
  }

  #complain(shown: string): void {
    const line = shown.split('\n').find((each) => !this.#before.has(each) && CANNOT.test(each) && !NOTHING_HEARD.test(each))
    if (line) throw new Trouble(`Claude cannot write down speech now. It says: ${line.replace(/^[^\p{L}/]+/u, '').trim()}`)
  }
  #quiet(): void {
    clearInterval(this.#keys)
    this.#waiting = []
  }
  close = (): Promise<void> => this.#claude.close()
}
