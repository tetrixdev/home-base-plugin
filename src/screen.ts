/**
 * A copy of what a terminal shows, in memory only, so that a page that comes (back) sees the
 * same. What a program prints can keep a terminal busy for ever, so the copy is made in a
 * thread that is given up when it does not answer; everything else goes on.
 */
import { Worker } from 'node:worker_threads'
import type { Doing } from './status.ts'

export interface Size { cols: number; rows: number }
export interface Copy extends Size { data: string }
export interface Request { data?: string; size?: Size; wantsCopy?: boolean; wantsText?: 'before the cursor' | 'all' }
export type Reply = { answer: string } | { doing: Doing } | { paste: boolean; copy?: Copy; text?: string }

/** Seconds without any answer. Counted, so a computer that slept does not count as one that is stuck. */
const PATIENCE = 5

export class Screen {
  #worker: Worker
  #limit: CountLimit
  #waiting: ((reply: { copy?: Copy; text?: string } | null) => void)[] = []
  #silent = 0
  #watch: NodeJS.Timeout
  /** The copy is lost: what is written is no longer looked at. */
  gone = false
  bracketedPaste = false

  /** `answer` gets the replies to what a program asks its terminal, `status` what it says it is doing. */
  constructor(size: Size, answer: (data: string) => void, status: (doing: Doing) => void = () => {}) {
    this.#limit = new CountLimit(size)
    this.#worker = new Worker(new URL('./screen-worker.ts', import.meta.url), { workerData: size })
    this.#worker.unref()
    this.#worker.on('message', (reply: Reply) => {
      if (this.gone) return
      if ('answer' in reply) return answer(reply.answer)
      if ('doing' in reply) return status(reply.doing)
      this.#silent = 0
      this.bracketedPaste = reply.paste
      this.#waiting.shift()?.(reply)
    })
    this.#worker.on('error', (error) => {
      console.error('The copy of a terminal failed:', error.message)
      this.dispose()
    })
    this.#watch = setInterval(() => {
      if (this.#waiting.length === 0) this.#silent = 0
      else if (++this.#silent >= PATIENCE) this.dispose()
    }, 1000)
    this.#watch.unref()
  }

  /** `then` gets what may go to the pages, at its turn: all is done in the order asked. Null when the copy is lost. */
  write(data: string, then: (shown: string | null) => void): void {
    const shown = this.#limit.pass(data)
    this.#ask({ data: shown }, (reply) => then(reply && shown))
  }
  resize(size: Size, then: () => void): void {
    this.#limit.size = size
    this.#ask({ size }, then)
  }
  /** Not called when the copy is lost. */
  copy(then: (copy: Copy) => void): void {
    this.#ask({ wantsCopy: true }, (reply) => { if (reply?.copy) then(reply.copy) })
  }
  /** What stands before the cursor, up to a few lines back. Null when the copy is lost. */
  beforeCursor(): Promise<string | null> {
    return new Promise((done) => this.#ask({ wantsText: 'before the cursor' }, (reply) => done(reply?.text ?? null)))
  }
  /** All that is on it now. Null when the copy is lost. */
  text(): Promise<string | null> {
    return new Promise((done) => this.#ask({ wantsText: 'all' }, (reply) => done(reply?.text ?? null)))
  }
  #ask(request: Request, then: (reply: { copy?: Copy; text?: string } | null) => void): void {
    if (this.gone) return then(null)
    this.#waiting.push(then)
    this.#worker.postMessage(request)
  }

  dispose(): void {
    if (this.gone) return
    this.gone = true
    clearInterval(this.#watch)
    void this.#worker.terminate()
    for (const then of this.#waiting.splice(0)) then(null)
  }
}

/** What a terminal does with these it does as often as the number says: scroll, insert and delete lines, tabs, repeat. */
const COUNTED = /[STLMIZb]/
const LINES = /[STLM]/
/** Characters that a terminal obeys in the middle of a sequence, or skips. */
const CONTROLS = '\\x00-\\x17\\x19\\x1c-\\x1f\\x7f'
const START = `(?:\\x1b[${CONTROLS}]*\\[|\\x9b)`
const SEQUENCE = new RegExp(`${START}[${CONTROLS}\\x20-\\x3f]*[@-~]`, 'g')
const UNFINISHED = new RegExp(`(?:\\x1b[${CONTROLS}]*|${START}[${CONTROLS}\\x20-\\x3f]*)$`)
const LONGEST = 4096

/**
 * Lowers the numbers of such sequences to the size of the screen; more has no use. Also for the
 * pages, which get the same. An unfinished sequence waits for its end, unless it is absurdly long.
 */
export class CountLimit {
  size: Size
  #held = ''
  constructor(size: Size) {
    this.size = size
  }
  pass(data: string): string {
    const all = this.#held + data
    const unfinished = all.slice(-LONGEST).match(UNFINISHED)?.[0] ?? ''
    this.#held = unfinished.length < LONGEST ? unfinished : ''
    return all.slice(0, all.length - this.#held.length).replace(SEQUENCE, (sequence) => {
      const final = sequence.at(-1)!
      if (!COUNTED.test(final)) return sequence
      const controls = new RegExp(`[${CONTROLS}]`, 'g')
      const most = LINES.test(final) ? this.size.rows : this.size.cols
      return (sequence.match(controls) ?? []).join('') +
        sequence.replace(controls, '').replace(/\d+/g, (count) => String(Math.min(Number(count), most)))
    })
  }
}
