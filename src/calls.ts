/**
 * The call of one person: one at a time, also over all persons here, because they share one account
 * of Claude, and a second call may disturb the first. It belongs to a conversation of the chat, which is lent
 * to it, and to a page, which can lose its connection for a moment and come back.
 */
import { randomUUID } from 'node:crypto'
import { Call } from './call.ts'
import { goFor, type Lends, type Lent } from './chat.ts'
import { Trouble } from './claude-terminal.ts'
import type { Message, Page } from './live.ts'
import type { Found } from './sound-programs.ts'
import type { Surroundings } from './terminal.ts'

interface Current {
  id: string
  page: Page
  /** Its connection is gone, and this waits for the next. */
  lost: NodeJS.Timeout | undefined
  call: Call | null
  lent: Lent | null
  /** What the page shows, for when it comes back. */
  now: Message
  /** What Claude does here, for the page: beside `now`, because it changes at other moments. */
  work: { works: boolean; asks: boolean; heard: string; refused: boolean; missed: boolean }
  trusts: ((yes: boolean) => void) | null
  since: number
  ending: Promise<void> | null
}

export class Calls {
  /** Those of everybody here that are in a call: one at a time. */
  #all: Set<Calls>
  #personId: string
  #chat: Lends
  #surroundings: Surroundings
  #patience: number
  #current: Current | null = null

  /** Calls as soon as the call before is gone. */
  #next: { page: Page } | null = null

  /** patience: how long it goes on without a connection. */
  constructor(personId: string, chat: Lends, surroundings: Surroundings, patience: number, all: Set<Calls>) {
    this.#all = all
    this.#personId = personId
    this.#chat = chat
    this.#surroundings = surroundings
    this.#patience = patience
  }
  get busy(): boolean {
    return this.#current !== null || this.#next !== null
  }
  #mine = (page: Page) => this.#current?.page === page ? this.#current : null

  /** `needs` says by failing what is missing. */
  async start(page: Page, { conversation, group, folder, mode, model, language }: Message, needs: () => Promise<{ file: string; programs: Found }>): Promise<void> {
    if (this.#next || (this.#current && !this.#current.ending)) return page.send({ type: 'hungup', why: 'You are already in a call. Hang up there first.' })
    if ([...this.#all].some((one) => one !== this && one.busy)) return page.send({ type: 'hungup', why: 'Somebody else here is in a call with this Claude account, and a second call can disturb it. Try again later.' })
    // It can be deleted while we wait or look for what is needed, and must not come back then.
    const known = this.#chat.knows(this.#personId, String(conversation))
    if (this.#current) {
      // Hung up already, and Claude takes a moment to end.
      const mine = this.#next = { page }
      await this.#current.ending
      if (this.#next !== mine) return
      this.#next = null
    }
    const current: Current = this.#current = { id: randomUUID(), page, lost: undefined, call: null, lent: null, now: {}, trusts: null, since: 0, ending: null, work: { works: false, asks: false, heard: '', refused: false, missed: false } }
    this.#all.add(this)
    const show = (doing: string) => this.#tell(current, { type: 'call', call: current.id, conversation, doing })
    show('starting')
    try {
      const { file, programs } = await needs()
      if (current.ending) return
      const lent = await this.#chat.lend(this.#personId, String(conversation), known, { group, folder, mode, model }, {
        hangUp: () => this.#end(current),
        changed: (works, asks) => this.#tellWork(current, { works, asks }),
      })
      if (typeof lent === 'string') throw new Trouble(lent, goFor(lent).go)
      current.lent = lent
      if (current.ending) return
      const call: Call = current.call = new Call({ ...lent.about, file, language: language === 'dutch' ? 'dutch' : 'english' }, programs, this.#surroundings, {
        state: (doing) => {
          if (doing !== 'starting') current.since ||= Date.now()
          if (!current.ending) show(doing)
        },
        sound: (sound) => { if (!current.ending) current.page.play(sound) },
        said: (line) => { lent.began(call.claudeId); lent.said(line) },
        heard: (heard) => this.#tellWork(current, { heard }),
        refused: () => this.#tellWork(current, { refused: true }),
        missed: () => { if (!current.work.missed) this.#tellWork(current, { missed: true }) },
        over: (why) => void this.#end(current, { why }),
      })
      const work = lent.takes(call)
      call.work = { ...work, begins: (request) => {
        lent.began(call.claudeId)
        work.begins(request)
        if (request) this.#tellWork(current, { refused: false, missed: false })
      } }
      await call.start((folder) => new Promise((answer) => {
        if (current.ending) return answer(false)
        current.trusts = (yes) => {
          current.trusts = null
          if (!current.ending) show('starting')
          answer(yes)
        }
        this.#tell(current, { type: 'trust', folder })
      }))
      work.ready()
    } catch (error) {
      if (current.ending) return
      if (!(error instanceof Trouble)) console.error('The call failed:', error)
      await this.#end(current, error instanceof Trouble ? { why: error.message, offer: error.offer } : { why: 'The call did not work. The log of home base says why.' })
    } finally {
      // It ended while the conversation was still on its way here.
      if (current.ending && !current.call) this.#giveBack(current)
    }
  }
  #tell(current: Current, message: Message): void {
    current.page.send(current.now = message)
  }
  #tellWork(current: Current, more: Partial<Current['work']>): void {
    const work = { ...current.work, ...more }
    if (current.ending || JSON.stringify(work) === JSON.stringify(current.work)) return
    current.page.send({ type: 'work', ...current.work = work })
  }
  hear(page: Page, sound: Buffer): void {
    this.#mine(page)?.call?.hear(sound)
  }
  trust(page: Page, yes: boolean): void {
    this.#mine(page)?.trusts?.(yes)
  }
  /** What Claude is doing now ends; the call does not. */
  stop(page: Page): void {
    this.#mine(page)?.lent?.stop()
  }
  hangUp(page: Page): void {
    if (this.#next?.page === page) this.#next = null
    const current = this.#mine(page)
    if (current) void this.#end(current)
  }
  /** The same page, over a new connection. */
  back(page: Page, id: unknown): void {
    const current = this.#current
    if (!current || current.id !== id || current.ending) return page.send({ type: 'hungup', why: 'The connection was away too long, so the call has ended.' })
    clearTimeout(current.lost)
    current.page = page
    page.send(current.now)
    page.send({ type: 'work', ...current.work })
  }
  left(page: Page): void {
    if (this.#next?.page === page) this.#next = null
    const current = this.#mine(page)
    if (!current || current.ending) return
    if (!page.allowed()) return void this.#end(current)
    clearTimeout(current.lost)
    current.lost = setTimeout(() => void this.#end(current), this.#patience)
  }
  recheck(): void {
    if (this.#current && !this.#current.page.allowed()) void this.#end(this.#current)
  }

  /** Resolves when the voice is gone. The chat has its conversation back, once Claude has done what it was doing. */
  #end(current: Current, { why, offer }: { why?: string; offer?: string | undefined } = {}): Promise<void> {
    return current.ending ??= (async () => {
      // First: what follows can already ask for it again.
      await null
      clearTimeout(current.lost)
      current.trusts?.(false)
      current.page.send({ type: 'hungup', why, offer })
      try {
        await current.call?.hangUp()
      } catch (error) {
        console.error('A call did not end well:', error)
      }
      this.#giveBack(current)
      if (this.#current === current) this.#current = null
      if (!this.busy) this.#all.delete(this)
    })()
  }
  #giveBack(current: Current): void {
    const { lent, since } = current
    current.lent = null
    const minutes = Math.round((Date.now() - since) / 60_000)
    lent?.hungUp(since ? `Call of ${minutes < 1 ? 'less than a minute' : minutes === 1 ? '1 minute' : `${minutes} minutes`}.` : null)
  }
  async close(): Promise<void> {
    this.#next = null
    if (this.#current) await this.#end(this.#current)
  }
}
