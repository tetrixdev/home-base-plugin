/**
 * Speaking instead of typing. The page around the frames has the microphone and sends the sound here;
 * back come the words, or in a call the voice of Claude. The sound is kept nowhere. One thing at a
 * time per person.
 */
import { join } from 'node:path'
import { Calls } from './calls.ts'
import type { Lends } from './chat.ts'
import { findClaude, isSignedIn } from './claude.ts'
import { Trouble, type Language } from './claude-terminal.ts'
import { Dictation } from './dictation.ts'
import type { Live, Message, Page, Visit } from './live.ts'
import { CannotFetch, type Found, type SoundPrograms } from './sound-programs.ts'
import { BYTES_PER_MS } from './sound-room.ts'
import type { Surroundings } from './terminal.ts'

/** Claude stays ready this long after the last words. */
const REST = 3 * 60_000
/** A call goes on this long without its page. */
const PATIENCE = 20_000
/** Speech may wait this long for Claude to be ready. */
const MOST_WAITING = 2 * 60_000 * BYTES_PER_MS

interface Turn {
  page: Page
  /** From before there is somebody to hear it. */
  early: Buffer[]
  size: number
  hears: Dictation | null
  tooLong: boolean
  said: Promise<void>
  finish(): void
  trusts: ((yes: boolean) => void) | null
  gone: boolean
}

export function voice(dataFolder: string, chat: Lends, programs: SoundPrograms, surroundings: Surroundings): Live {
  const people = new Map<string, Voice>()
  const calling = new Set<Calls>()
  return {
    visit(personId, page) {
      let one = people.get(personId)
      if (!one) people.set(personId, one = new Voice(surroundings.own.dictation, programs, surroundings, new Calls(personId, chat, surroundings, PATIENCE, calling)))
      return one.visit(page)
    },
    // Dictation needs nothing: a page that may not stay is closed, and it does not go on without its page.
    recheck() { for (const { calls } of people.values()) calls.recheck() },
    async close() {
      await Promise.all([...[...people.values()].map((one) => one.close()), ...[...people.values()].map(({ calls }) => calls.close()), programs.close()])
    },
  }
}

class Voice {
  readonly calls: Calls
  #folder: string
  #programs: SoundPrograms
  #surroundings: Surroundings
  #resting: NodeJS.Timeout | undefined
  #dictation: Dictation | null = null
  #turn: Turn | null = null

  constructor(folder: string, programs: SoundPrograms, surroundings: Surroundings, calls: Calls) {
    this.calls = calls
    this.#folder = folder
    this.#programs = programs
    this.#surroundings = surroundings
  }

  visit(page: Page): Visit {
    const mine = () => this.#turn?.page === page ? this.#turn : null
    return {
      receive: (message: Message) => {
        const { type, language, yes } = message
        if (type === 'call' && this.#turn) page.send({ type: 'hungup', why: 'You are dictating. Stop that first, and call then.' })
        else if (type === 'call') void this.calls.start(page, message, () => this.#needs())
        else if (type === 'hangup') this.calls.hangUp(page)
        else if (type === 'stop') this.calls.stop(page)
        else if (type === 'back') this.calls.back(page, message.call)
        else if (type === 'listen' && !mine()) void this.#listen(page, language === 'dutch' ? 'dutch' : 'english')
        else if (type === 'finish') {
          // Stopped instead of answering.
          mine()?.trusts?.(false)
          mine()?.finish()
        }
        else if (type === 'trust') {
          mine()?.trusts?.(yes === true)
          this.calls.trust(page, yes === true)
        }
        else if (type === 'fetch') void this.#fetch(page)
        else return false
        return true
      },
      hear: (sound) => {
        const turn = mine()
        if (sound.length % 2) return
        if (!turn) return this.calls.hear(page, sound)
        if (turn.hears) return turn.hears.hear(sound)
        turn.early.push(sound)
        if ((turn.size += sound.length) < MOST_WAITING || turn.tooLong) return
        turn.tooLong = true
        turn.trusts?.(false)
        void this.close()
      },
      left: () => {
        this.calls.left(page)
        const turn = mine()
        if (!turn) return
        // Halfway, so what stands in Claude's box now belongs to nobody.
        turn.gone = true
        turn.trusts?.(false)
        turn.finish()
        this.#turn = null
        void this.close()
      },
    }
  }

  async #listen(page: Page, language: Language): Promise<void> {
    if (this.#turn || this.calls.busy) return page.send({ type: 'problem', why: this.#turn ? 'You are dictating on another page. Stop there first.' : 'You are in a call. Hang up first.' })
    const { promise: said, resolve: finish } = Promise.withResolvers<void>()
    const turn: Turn = this.#turn = { page, early: [], size: 0, hears: null, tooLong: false, said, finish, trusts: null, gone: false }
    clearTimeout(this.#resting)
    let words: string | null = null
    let problem: Message | null = null
    let lost = ''
    try {
      const dictation = await this.#ready(turn, language)
      if (turn.gone) return
      for (const sound of turn.early.splice(0)) dictation.hear(sound)
      turn.hears = dictation
      await dictation.listen()
      page.send({ type: 'listening' })
      if (!await dictation.hearsUntil(said)) lost = 'Claude stopped listening by itself, so your last words may be missing. Press again to go on.'
      words = await dictation.finish()
      if (dictation.missed) lost ||= 'Claude did not hear all of it, so some words may be missing. Read it before you send it.'
      // What was said meanwhile still waits at its microphone.
      if (lost) void this.close()
    } catch (error) {
      if (turn.gone) return
      if (!(error instanceof Trouble) && !turn.tooLong) console.error('Dictation failed:', error)
      problem = { type: 'problem', ...(turn.tooLong ? { why: 'Claude took too long to get ready, so what you said is lost. Try again.' } : error instanceof Trouble ? { why: error.message, offer: error.offer } : { why: 'Dictation did not work. The log of home base says why.' }) }
      void this.close()
    } finally {
      if (this.#turn === turn) {
        this.#turn = null
        this.#resting = setTimeout(() => void this.close(), REST).unref()
      }
    }
    page.send(problem ?? { type: 'text', text: words, ...(lost && { why: lost }) })
  }
  /** What hearing and speaking cannot do without. */
  async #needs(look = true): Promise<{ file: string; programs: Found }> {
    const { env } = this.#surroundings
    const file = findClaude(env)
    if (!file) throw new Trouble('Claude is not installed on the machine that runs home base.')
    const programs = this.#programs.find()
    if (!programs) throw new Trouble('To hear you, Claude needs PulseAudio and arecord on the machine that runs home base. Home base can get them from that system’s own supplier, for itself alone. They take about 20 MB there.', 'fetch')
    if (look && await isSignedIn(file, env) === false) throw new Trouble('Claude is not signed in. Do that in the terminal first, and press again.', 'terminal')
    return { file, programs }
  }
  async #ready(turn: Turn, language: Language): Promise<Dictation> {
    if (this.#dictation?.ended || this.#dictation?.language !== language) void this.close()
    const { file, programs } = await this.#needs(!this.#dictation)
    if (turn.gone) throw new Trouble('')
    const dictation = this.#dictation ??= new Dictation(file, this.#folder, language, programs, this.#surroundings)
    await dictation.ready((folder) => new Promise((answer) => {
      if (turn.gone) return answer(false)
      turn.trusts = answer
      turn.page.send({ type: 'trust', folder })
    }))
    return dictation
  }
  async #fetch(page: Page): Promise<void> {
    page.send({ type: 'fetching' })
    const why = await this.#programs.fetch().then(() => null, (error) => {
      if (error instanceof CannotFetch) return error.message
      console.error('The sound programs could not be fetched:', error)
      return 'The sound programs could not be put in place. The log of home base says why.'
    })
    page.send(why ? { type: 'problem', why, offer: 'fetch' } : { type: 'fetched' })
  }

  async close(): Promise<void> {
    clearTimeout(this.#resting)
    const ending = this.#dictation
    this.#dictation = null
    await ending?.close()
  }
}
