/**
 * What a person sends with the text box, for one run of Claude. It never answers a question that
 * Claude asks: the text goes in as pasted, which questions ignore, and is sent with a key that only
 * Claude's own text box knows. While Claude is busy it waits here, and nothing of it outlives the run.
 */
import { setTimeout as wait } from 'node:timers/promises'
import type { Screen } from './screen.ts'
import type { Doing } from './status.ts'

/** Between two messages: a program can take what arrives together for one text. */
const APART = 80
/**
 * Ctrl+X Ctrl+S, "send now" in Claude (chat:sendNow). Enter also says yes to questions, even after
 * Ctrl+X. This exists only where a message is typed. https://code.claude.com/docs/en/keybindings
 */
const SEND = '\x18\x13'
/** How long a text gets to turn up in Claude's own box, and how often to look. */
const PATIENCE = 2000
const LOOK = 40
/** So long must Claude be at rest: a question can follow at once. */
const SETTLED = 400
const MAX_WAITING = 20
/** What Claude shows for a long text, without spaces. */
const SHORTENED = /\[Pastedtext#\d+(\+\d+lines)?\]$/
/** Claude's own box with nothing in it. */
const EMPTY = /^\s*[❯›>]?\s*$/

/** Without what a terminal may draw differently: spaces, line ends, and marks that go with a letter. */
const bare = (text: string) => text.normalize('NFC').replace(/[\s\p{Cf}\p{M}]/gu, '')

/** Why a message still waits. Only the first goes by itself; for the others a person decides. */
type Why = 'busy' | 'interrupted' | 'error' | 'question' | 'draft'
interface Waiting { id: number; text: string; why: Why; sending: boolean; from: Sender }
/** sent: certain. left: gone from Claude's box, but no sign that it was sent. stands: still in there. */
type Outcome = 'sent' | 'left' | 'stands' | 'question' | 'draft' | 'gone' | 'refused'

export interface Sender {
  send(message: Record<string, unknown>): void
  /** The device it came from is still signed in. A closed page or a lost connection does not matter. */
  allowed(): boolean
}
/** Why a text comes back: Claude stopped, its device was signed out or removed, or it may have arrived. */
export type Returned = 'stopped' | 'signed out' | 'unsure'
export interface Around {
  write(data: string): void
  screen: Screen
  goesOn(): boolean
  everyone(message: Record<string, unknown>): void
  /** For whoever sent it, or else for whoever is there. */
  back(from: Sender, text: string, why: Returned): void
}

let count = 0

export class Messages {
  #around: Around
  #doing: Doing = 'unknown'
  /** Has been at rest once: past the questions at the start. */
  #started = false
  /** Claude works on something, or did until a question came up. */
  #atWork = false
  /** The key for sending did send in this run, so nobody gave it another meaning. */
  #proven = false
  /** Counts the times Claude began something. */
  #began = 0
  #settling: NodeJS.Timeout | undefined
  #waiting: Waiting[] = []
  #turn: Promise<unknown> = Promise.resolve()

  constructor(around: Around) {
    this.#around = around
  }

  // --- what Claude says it is doing ---

  status(now: Doing): void {
    const [was, wasAtWork] = [this.#doing, this.#atWork]
    this.#doing = now
    if (now === 'working') this.#began++
    if (now !== 'blocked') this.#atWork = now === 'working'
    clearTimeout(this.#settling)
    if (now === 'idle' || now === 'done') this.#settling = setTimeout(() => {
      this.#started = true
      this.#next()
    }, SETTLED)
    // Stopped by a person: they decide again. And an error would only take the next one along.
    if (now === 'error' || (now === 'idle' && wasAtWork)) this.#park(now === 'error' ? 'error' : 'interrupted')
    if ((was === 'blocked') !== (now === 'blocked') && this.#waiting.length) this.tell()
  }
  get #asks(): boolean {
    return this.#doing === 'blocked'
  }
  get #busy(): boolean {
    return this.#doing === 'working' || this.#asks
  }
  #park(why: Why): void {
    for (const each of this.#waiting) if (each.why === 'busy' && !each.sending) each.why = why
    this.tell()
  }
  #next(): void {
    const next = this.#waiting.find(({ why }) => why === 'busy')
    if (next && !next.sending && !this.#busy) this.#send(next, true)
  }

  // --- what people do ---

  say(from: Sender, typed: string, id: unknown, anyway: boolean): void {
    const text = clean(typed)
    this.#inTurn(async () => {
      if (!from.allowed()) return this.#around.back(from, text, 'signed out')
      if (!bare(text)) return from.send({ type: 'said', id })
      if (this.#doing === 'unknown' && !anyway) {
        await this.#comes(() => this.#doing !== 'unknown')
        // Nothing heard at all, so we cannot know whether it is busy.
        if (this.#doing === 'unknown') return from.send({ type: 'held', id, unknown: true })
      }
      if (this.#doing !== 'unknown' && !this.#started) await this.#comes(() => this.#started || this.#asks)
      if (this.#doing !== 'unknown' && !this.#started) return from.send({ type: 'held', id })
      if (this.#busy || this.#waiting.some(({ why }) => why === 'busy')) {
        if (this.#waiting.length >= MAX_WAITING) return from.send({ type: 'held', id, full: true })
        this.#waiting.push({ id: ++count, text, why: 'busy', sending: false, from })
        from.send({ type: 'said', id })
        this.tell()
        // It may just have finished.
        if (!this.#busy) this.#next()
        return
      }
      const outcome = await this.#deliver(from, text, false)
      if (outcome === 'sent') from.send({ type: 'said', id })
      else if (outcome === 'left') from.send({ type: 'unsure', id })
      else if (outcome === 'refused') this.#around.back(from, text, 'signed out')
      else if (outcome === 'stands') from.send({ type: 'stands', id })
      // Otherwise the page says that it may not have arrived.
      else if (outcome !== 'gone') from.send({ type: 'held', id })
    })
  }
  /** Each only once, whoever asks: it is taken before anything else happens. */
  now(id: unknown): void {
    const one = this.#find(id)
    if (one) this.#send(one, false)
  }
  cancel(id: unknown): string | null {
    const one = this.#find(id)
    if (!one) return null
    this.#remove(one)
    return one.text
  }
  tell(to: Pick<Sender, 'send'> = { send: this.#around.everyone }): void {
    to.send({ type: 'waiting', asks: this.#asks, messages: this.#waiting.map(({ id, text, why, sending }) => ({ id, text, why, sending })) })
  }
  /** Claude ends: what waited goes back to the people. */
  end(): void {
    clearTimeout(this.#settling)
    for (const { from, text, sending } of this.#waiting.splice(0)) this.#around.back(from, text, sending ? 'unsure' : 'stopped')
    this.tell()
  }
  /** In turn, so that what is on its way goes first and the order stays. */
  recheck(): void {
    if (this.#waiting.some(({ from }) => !from.allowed())) this.#inTurn(async () => {
      for (const one of this.#waiting.filter((each) => !each.sending && !each.from.allowed())) this.#refuse(one)
    })
  }
  #refuse(one: Waiting): void {
    this.#remove(one)
    this.#around.back(one.from, one.text, 'signed out')
  }

  #find = (id: unknown) => this.#waiting.find((each) => each.id === id && !each.sending)
  #remove(one: Waiting): void {
    this.#waiting = this.#waiting.filter((each) => each !== one)
    this.tell()
  }
  #send(one: Waiting, byItself: boolean): void {
    one.sending = true
    this.tell()
    this.#inTurn(async () => {
      const outcome = byItself && this.#busy ? null : await this.#deliver(one.from, one.text, byItself)
      // Ended meanwhile: it has gone back already.
      if (!this.#waiting.includes(one)) return
      one.sending = false
      if (outcome === 'refused') return this.#refuse(one)
      if (outcome === null) one.why = 'busy'
      else if (outcome === 'question') one.why = this.#busy ? 'busy' : 'question'
      else if (outcome === 'draft') one.why = 'draft'
      else {
        this.#remove(one)
        if (outcome === 'left') this.#around.back(one.from, one.text, 'unsure')
        if (outcome === 'stands') this.#around.everyone({ type: 'stands' })
        return
      }
      this.tell()
    })
  }

  // --- into Claude's own box, and off ---

  /** One after the other, or what two devices send at the same moment becomes one message. */
  #inTurn(work: () => Promise<unknown>): void {
    this.#turn = this.#turn.then(() => this.#around.goesOn() ? work() : undefined)
      .catch((error) => console.error('A message could not be passed on:', (error as Error).message))
  }
  /** Looks for a while whether something holds, of what stands before the cursor. */
  async #comes(there: (now: string) => boolean): Promise<boolean> {
    for (const end = Date.now() + PATIENCE; this.#around.goesOn(); await wait(LOOK)) {
      const now = await this.#around.screen.beforeCursor()
      if (now !== null && there(now)) return true
      if (now === null || Date.now() > end) return false
    }
    return false
  }
  async #deliver(from: Sender, text: string, byItself: boolean): Promise<Outcome> {
    const { write, screen, goesOn } = this.#around
    const or = (outcome: Outcome): Outcome => goesOn() ? outcome : 'gone'
    let before = ''
    const ready = await this.#comes((now) => {
      before = bare(now)
      return screen.bracketedPaste && (!byItself || EMPTY.test(now.split('\n').at(-2) ?? ''))
    })
    if (!ready) return or(screen.bracketedPaste && byItself ? 'draft' : 'question')
    // Its box can be there behind the question; the text would be left in it.
    if (this.#asks) return 'question'
    if (!from.allowed()) return 'refused'
    // One character with a space, so that it is not the number or letter of an answer either.
    write(`\x1b[200~${text.length === 1 ? `${text} ` : text}\x1b[201~`)
    const tail = bare(text).slice(-24)
    const turnedUp = await this.#comes((now) => bare(now) !== before && (bare(now).endsWith(tail) || SHORTENED.test(bare(now))))
    if (!turnedUp) return or('question')
    const typed = bare(await screen.beforeCursor() ?? '')
    if (!goesOn()) return 'gone'
    const [began, wasBusy] = [this.#began, this.#busy]
    write(SEND)
    const left = await this.#comes((now) => bare(now) !== typed)
    // Claude begins at once. If it was at work already it says nothing new, and the key must have worked before.
    if (left && !wasBusy && await this.#comes(() => this.#began > began)) this.#proven = true
    const sure = left && (wasBusy ? this.#proven : this.#began > began)
    await wait(APART)
    return sure ? 'sent' : or(left ? 'left' : 'stands')
  }
}

/** Without control characters, so text can only be text and never a key press. */
const clean = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, '')
