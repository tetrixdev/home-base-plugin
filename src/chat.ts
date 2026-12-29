/**
 * The chat page: the unmodified `claude` with message bubbles instead of a terminal. A
 * conversation belongs to the server and is kept on its disk; pages come and go. Several can be at
 * work at once, each with a process of its own (`chat-run.ts`); looking at another stops nothing.
 */
import { existsSync } from 'node:fs'
import { Cards, type Allowed } from './cards.ts'
import type { About, Line } from './call.ts'
import type { ChatFiles } from './chat-files.ts'
import { plainly, type Card, type ChatRecord, type Choice, type Conversation, type Hit } from './chat-record.ts'
import { Conversing, safely } from './chat-run.ts'
import type { Mode, Talking } from './claude-stream.ts'
import { findClaude, isSignedIn } from './claude.ts'
import { looksLikeKey } from './hiding.ts'
import type { Live, Message, Page, Visit } from './live.ts'
import { inShort, typedFolder } from './own-folders.ts'
import type { InTerminal, Guarded } from './terminal.ts'
import { shorten } from './tool-words.ts'
import { usageOf, type Usage } from './usage.ts'

/** Items a page gets at once; older ones when it asks. */
const AT_ONCE = 150
const MAX_TEXT = 100_000
/** Of the work of helpers, for the overview. */
const MOST_STRETCHES = 200
const MOST_HITS = 50
/** No further conversation gets a process of Claude with less memory left than this. There is no other limit, unless the person sets one. */
const ROOM = 500 * 1024 * 1024
/** One that has nothing to do is ended after this long, and started again when it is needed. */
const REST = 10 * 60_000
const IN_TERMINAL = 'This conversation is open in the terminal. Stop it there first.'
/** Where the person can do something about it, for a button beside the words. */
export const goFor = (why: string): { go?: 'terminal' } => why === IN_TERMINAL ? { go: 'terminal' } : {}
const PERSON_DOES = new Set<unknown>(['say', 'no-key', 'answer', 'stop', 'cancel', 'again', 'open', 'delete', 'end-work', 'search', 'place', 'rename', 'move', 'away-group', 'delete-group', 'bring-back', 'forget', 'archive', 'restore', 'choose', 'mode', 'folder', 'take-back', 'new-group', 'rename-group', 'remove-group'])
const nameOf = (given: unknown) => typeof given === 'string' ? given.replace(/\s+/g, ' ').trim().slice(0, 100) : ''
const isMode = (given: unknown): given is Mode => given === 'default' || given === 'auto'
/** Of a new conversation. The person who runs this chose it. */
const USUAL_MODE: Mode = 'auto'
const GROUP_GOES = 'This group is being deleted. Choose another one.'
const NO_FOLDER = 'The folder that was chosen for this conversation is not there any more. Choose another.'
const ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/

/** A conversation while a call has it. */
export interface Lent {
  about: Omit<About, 'file' | 'language'>
  /** Its Claude is the process of the conversation from here on. */
  takes(claude: Talking): ReturnType<Conversing['takes']>
  /** Something was said, so Claude has a conversation of this name now. */
  began(claudeId: string): void
  said(line: Line): void
  /** What Claude is doing now ends; the call does not. */
  stop(): void
  /** The voice is gone. Its Claude goes on until its work is done. note: for in the conversation. */
  hungUp(note: string | null): void
}
/** What a call wants to know of its conversation. */
export interface InCall {
  hangUp(): Promise<void>
  /** Claude does something now, or waits for an answer of the person on the page. */
  changed(works: boolean, asks: boolean): void
}
export interface Lends {
  knows(personId: string, id: string): boolean
  /** Or, in words, why not. */
  /** known: whether it was there when the person pressed. */
  lend(personId: string, id: string, known: boolean, where: Where, call: InCall): Promise<Lent | string>
}
/** For a call that begins a conversation: what the person chose for it. */
export interface Where { group: unknown; folder: unknown; mode: unknown; model?: unknown }
/** Characters of what was said before that a call is told. */
const RECENT = 8000

export function chat(record: ChatRecord, files: ChatFiles, surroundings: Guarded, terminal: InTerminal): Live & Lends {
  const people = new Map<string, Chat>()
  const of = (personId: string) => {
    let one = people.get(personId)
    if (!one) people.set(personId, one = new Chat(record, files, personId, surroundings, terminal))
    return one
  }
  return {
    visit: (personId, page) => of(personId).visit(page),
    knows: (personId, id) => record.conversation(personId, id) !== null,
    lend: (personId, ...rest) => of(personId).lend(...rest),
    busy: () => [...people.values()].some((one) => one.busy),
    recheck: () => { for (const one of people.values()) one.recheck() },
    close: async () => {
      await Promise.all([...people.values()].map((one) => one.close()))
      record.close()
    },
  }
}

/** choice: for a new conversation. group: where a new conversation of this page goes. told: the overview it has. */
interface Viewer extends Page { shows: string | null; group: string | null; told: string; choice: Choice; searches?: unknown }

class Chat {
  #record: ChatRecord
  #files: ChatFiles
  #personId: string
  #surroundings: Guarded
  #terminal: InTerminal
  #viewers = new Set<Viewer>()
  #inCall: { id: string; call: InCall } | null = null
  /** Those that did something since home base started. */
  #conversing = new Map<string, Conversing>()
  #cards: Cards
  #allowed: Allowed
  /** What last ran where the person chose no model. */
  #usual: string | null = null
  #installed = true
  #signedIn: boolean | null = null
  #closed = false
  /** Being deleted, for which Claude has to stop first: nothing new goes in. */
  #deleting = new Set<string>()
  /** Conversations at work at once. Helpers of Claude are part of theirs and do not count. */
  #most: number
  #resting = setInterval(() => {
    this.#endRested(Date.now() - REST)
    void safely(() => this.#forget(null))
  }, 60_000).unref()

  constructor(record: ChatRecord, files: ChatFiles, personId: string, surroundings: Guarded, terminal: InTerminal) {
    this.#record = record
    this.#files = files
    this.#personId = personId
    this.#surroundings = surroundings
    this.#terminal = terminal
    this.#cards = new Cards(surroundings)
    this.#allowed = record.cardServers(personId)
    this.#most = Number(surroundings.env.HOME_BASE_AT_ONCE) || Infinity
    surroundings.door.whenSaved((name) => {
      if (this.#closed) return
      for (const id of record.askedFor(personId, name)) void safely(() => { if (!this.#deleting.has(id)) this.#one(id).keySaved(name) })
    })
  }

  visit(page: Page): Visit {
    const viewer: Viewer = { ...page, shows: null, group: null, told: '', choice: { model: '', effort: '' } }
    this.#viewers.add(viewer)
    this.#lookNow()
    return {
      receive: (message) => {
        this.#receive(viewer, message)
        // A page that has its connection back asks again for what it shows, or chose, and nobody did anything.
        return PERSON_DOES.has(message.type) && message.again !== true
      },
      left: () => { this.#viewers.delete(viewer) },
    }
  }
  recheck(): void {
    for (const one of this.#conversing.values()) void safely(() => one.recheck())
  }
  async close(): Promise<void> {
    this.#closed = true
    clearInterval(this.#resting)
    this.#cards.close()
    await Promise.all([...this.#conversing.values()].map((one) => one.close()))
  }

  #receive(viewer: Viewer, message: Message): void {
    const { type, conversation: id } = message
    if (type === 'look') return this.#lookNow()
    // Without a conversation: the one last used, or none yet.
    if (type === 'open') {
      if (typeof message.group === 'string') viewer.group = message.group
      // Deleted while this page had no connection.
      if (Array.isArray(message.typed)) for (const key of message.typed.slice(0, 100)) if (typeof key === 'string' && this.#record.goneForGood(key)) viewer.send({ type: 'deleted', conversation: key })
      return this.#show(viewer, id === null ? null : id === undefined ? this.#record.list(this.#personId)[0] ?? null
        : this.#record.conversation(this.#personId, id), Number(message.since) || 0, Number(message.at) || 0, id ?? undefined)
    }
    // Of one group, or of all.
    if (type === 'archived') return viewer.send({ type: 'archived', group: message.group ?? null, conversations: this.#record.list(this.#personId, true).filter(({ groupId }) => !message.group || groupId === message.group).map(({ id, title, usedAt }) => ({ id, title, usedAt })) })
    if (type === 'thrown') return this.#tellThrown(viewer)
    if (type === 'bring-back' || type === 'forget') return void safely(() => type === 'forget' ? this.#forget(String(id)) : this.#bringBack(viewer, String(id)))
    if (type === 'new-group' || type === 'rename-group' || type === 'remove-group' || type === 'away-group' || type === 'delete-group') return this.#group(viewer, message)
    if (type === 'search') return void safely(() => this.#search(viewer, message))
    if (type === 'models') return viewer.send({ type: 'models', models: this.#record.offers(this.#personId) })
    if (type === 'choose') return this.#choose(viewer, message)
    if (type === 'mode') {
      const known = this.#record.conversation(this.#personId, id)
      if (known && isMode(message.mode)) this.#one(known.id).setMode(message.mode)
      return this.#tellState([viewer])
    }
    if (type === 'folders') {
      const usual = this.#terminal.folder(this.#personId)
      return viewer.send({ type: 'folders', folders: [...new Set([usual, ...this.#record.folders(this.#personId, 8)])].map((path) => ({ path, name: inShort(path, this.#surroundings.env) })) })
    }
    if (type === 'folder') return this.#folder(viewer, message)
    if (type === 'usage') return void safely(async () => viewer.send({ type: 'usage', usage: await this.#howMuch() }))
    if (type === 'say') return this.#say(viewer, message)
    const conversation = this.#record.conversation(this.#personId, id)
    if (!conversation) return
    if (type === 'earlier') return viewer.send({ type: 'items', conversation: id, items: this.#record.before(conversation.id, Number(message.before) || 0, AT_ONCE), earlier: true })
    if (type === 'overview') return viewer.send({ type: 'overview', conversation: id, stretches: this.#record.stretches(conversation.id, MOST_STRETCHES), pages: this.#record.pages(conversation.id) })
    if (type === 'card') {
      const card = this.#card(conversation, message.item)
      return viewer.send({ type: 'card', conversation: id, item: message.item, ...card, ...(card && { reads: this.#cards.reads(conversation.id, card.server) }) })
    }
    if (type === 'card-server') {
      this.#cards.allow(conversation.id, message.name, message.may === true, this.#allowed)
      return viewer.send({ type: 'tools', servers: this.#cards.servers(conversation.id, this.#allowed) })
    }
    if (type === 'card-call') return void safely(() => this.#cardCalls(viewer, conversation, message))
    if (type === 'allowed') return viewer.send({ type: 'allowed', rules: this.#one(conversation.id).allowed() })
    if (type === 'take-back') return void safely(async () => {
      const one = this.#one(conversation.id)
      await one.takeBack(message.rule)
      viewer.send({ type: 'allowed', rules: one.allowed() })
    })
    if (type === 'tools') return void safely(async () => viewer.send({ type: 'tools', servers: await this.#one(conversation.id).tools() }))
    if (type === 'read' || type === 'rename' || type === 'move' || type === 'place' || type === 'restore') {
      const into = type === 'move' ? this.#record.group(this.#personId, message.group).id : conversation.groupId
      if ((type === 'move' || type === 'restore') && this.#deleting.has(into)) return viewer.send({ type: 'refused', why: GROUP_GOES })
      if (type === 'read') this.#record.mark(conversation.id, 'news', false)
      else if (type === 'rename') this.#record.rename(conversation.id, nameOf(message.name))
      else if (type === 'place') this.#record.place(conversation.id, conversation.groupId, message.before)
      else if (type === 'move') this.#record.move(conversation.id, into)
      else this.#record.mark(conversation.id, 'archived', false)
      return this.#tellState()
    }
    if (type === 'archive') return void safely(() => this.#archive(conversation.id))
    // Only a closed one. It can come back for a while.
    if (type === 'delete') return conversation.archived ? void safely(() => this.#throwAway(conversation.id, [], () => this.#record.throwAway(this.#personId, conversation.id))) : undefined
    const one = this.#one(conversation.id)
    if (type === 'stop') one.stop(true)
    else if (type === 'end-work') one.endWork(message.work)
    else if (type === 'answer') {
      const typed = (Array.isArray(message.answers) ? message.answers : []).map((each: any) => String(each?.other ?? '')).join('\n')
      if (this.#surroundings.door.finds(typed)) viewer.send({ type: 'refused', conversation: conversation.id, item: message.item, why: 'One of your keys is in this answer. Take it out: Claude can use a key by its name.' })
      else one.answer(message)
    }
    else if (type === 'no-key') one.noKey(message.item)
    else if (type === 'cancel') one.cancel(viewer, message.item, message.change === true)
    else if (type === 'again') {
      const why = this.#whyNot(conversation.id, conversation)
      if (why) viewer.send({ type: 'refused', conversation: conversation.id, why, ...goFor(why) })
      else one.again(viewer, message.item)
    }
  }
  /** Only of a server that may show cards, also if that changed since. */
  #card({ id }: Conversation, item: unknown): Card | null {
    const card = this.#record.card(id, item)
    return card && this.#cards.may(id, card.server, this.#allowed) ? card : null
  }
  async #cardCalls(viewer: Viewer, conversation: Conversation, { item, call, name, given }: Message): Promise<void> {
    const { id, folder } = conversation
    const card = this.#card(conversation, item)
    if (!card) return
    const answer = await this.#cards.call(id, folder, card.server, String(name), given ?? {}).then((result) => ({ result }), (error) => ({ error: (error as Error).message }))
    // Home base asks this server itself, so no hook and no filter saw the answer.
    viewer.send({ type: 'card-result', call, ...this.#surroundings.door.clean(answer) })
  }
  #one(id: string): Conversing {
    let one = this.#conversing.get(id)
    if (!one) this.#conversing.set(id, one = new Conversing(id, {
      record: this.#record, surroundings: this.#surroundings, cards: this.#cards, allowed: this.#allowed,
      filesFolder: this.#files.folderOf(this.#personId),
      handedFolder: this.#files.folderOf(this.#personId, 'handed'),
      take: (path, wanted, most, change) => this.#files.take(this.#personId, path, wanted, most, change),
      drop: (file) => this.#files.drop(this.#personId, [file.id]),
      forClaude: (text, files) => this.#files.forClaude(this.#personId, text, files),
      tell: (message) => { for (const viewer of this.#viewers) if (viewer.shows === id) viewer.send(message) },
      changed: () => {
        this.#tellState([...this.#viewers].filter(({ shows }) => shows === id))
        const it = this.#conversing.get(id)
        if (it && this.#inCall?.id === id) this.#inCall.call.changed(it.doing !== 'idle' && it.doing !== 'starting', it.asks)
      },
      stored: () => this.#record.conversation(this.#personId, id),
      look: () => this.#lookNow(),
      offers: (models) => this.#record.keepOffers(this.#personId, models),
      ready: () => this.#ready(id),
    }))
    return one
  }

  // --- what pages see ---

  /** at: the item to show it at, which can be long ago. asked: which one, if that is not there. */
  #show(viewer: Viewer, conversation: Conversation | null, since: number, at = 0, asked?: unknown): void {
    if (conversation) this.#conversing.get(conversation.id)?.save()
    viewer.shows = conversation?.id ?? null
    if (conversation) viewer.group = conversation.groupId
    if (conversation && !conversation.archived) this.#record.used(conversation.id)
    this.#tellState([viewer])
    // Too much was missed, or nothing seen yet: the last part, as if it was opened anew.
    const newer = conversation && since > 0 ? this.#record.since(conversation.id, since) : null
    if (newer && newer.length <= AT_ONCE) return viewer.send({ type: 'items', conversation: conversation!.id, items: newer, missed: true })
    const last = conversation ? this.#record.before(conversation.id, Number.MAX_SAFE_INTEGER, AT_ONCE) : []
    const items = conversation && at && !last.some(({ id }) => id === at) ? this.#record.around(conversation.id, at, AT_ONCE / 5) : last
    const more = Boolean(items.length && this.#record.before(conversation!.id, items[0]!.place, 1).length)
    viewer.send({ type: 'items', conversation: conversation?.id ?? null, items, all: true, more, ...(!conversation && asked !== undefined && { gone: asked }) })
  }
  #tellState(to: Iterable<Viewer> = this.#viewers): void {
    for (const viewer of to) {
      const shown = viewer.shows ? this.#record.conversation(this.#personId, viewer.shows) : null
      const folder = shown?.folder ?? this.#terminal.folder(this.#personId)
      const one = shown && this.#conversing.get(shown.id)
      if (shown && !shown.model && one?.model) this.#usual = one.model
      const { id, name } = this.#record.group(this.#personId, shown?.groupId ?? viewer.group)
      viewer.send({
        type: 'state', conversation: shown && { id: shown.id, title: shown.title, archived: shown.archived }, group: { id, name },
        folder: inShort(folder, this.#surroundings.env),
        model: this.#model(shown ?? viewer.choice, one?.model ?? null),
        doing: one ? one.doing : 'idle', call: Boolean(one?.inCall), afterCall: Boolean(one?.afterCall), waits: one ? one.waits : { about: '', lasts: 0 }, mode: (one?.runs && one.mode) || (shown ? shown.mode : USUAL_MODE), work: one ? one.work : [],
        team: shown?.team ?? false, worked: shown !== null && this.#record.hasWork(shown.id),
        installed: this.#installed, signedIn: this.#signedIn,
      })
    }
    this.#tellGroups()
  }
  /** All groups with their conversations, and what goes on in each. Only when that changed. */
  #tellGroups(): void {
    const groups = this.#record.groups(this.#personId).map(({ id, name, away }) => ({ id, name, away, closed: this.#record.closed(id), conversations: this.#record.inGroup(id).map((conversation) => {
      const { id, title, news, failed } = conversation
      const one = this.#conversing.get(id)
      return { id, title, at: this.#record.lastAt(conversation), planned: Boolean(one?.work.some(({ kind }) => kind === 'timer')), mark: one?.asks ? 'asks' : one?.busy ? 'busy' : failed ? 'failed' : news ? 'news' : '' }
    }) }))
    const message = { type: 'groups', groups }
    const told = JSON.stringify(message)
    for (const viewer of this.#viewers) {
      if (viewer.told === told) continue
      viewer.told = told
      viewer.send(message)
    }
  }
  #offered(given: unknown): Choice | null {
    const { model, effort } = (given ?? {}) as Record<string, unknown>
    const offer = this.#record.offers(this.#personId).find(({ value }) => value === model)
    return offer ? { model: offer.value, effort: offer.efforts.length && (effort === 'default' || offer.efforts.includes(String(effort))) ? String(effort) : '' } : null
  }
  /** Only what Claude offers. Of a new conversation it is kept until its first message. Going back to "not chosen" is not possible: Claude Code has no way to do that. */
  #choose(viewer: Viewer, { conversation: id, ...given }: Message): void {
    const choice = this.#offered(given)
    if (!choice) return
    const known = this.#record.conversation(this.#personId, id)
    if (known) this.#one(known.id).choose(choice)
    else if (id === null) viewer.choice = choice
    this.#tellState([viewer])
  }
  /** What answers, in a word: also if the person chose nothing. */
  #model({ model, effort }: Choice, runs: string | null): { value: string; effort: string; name: string } {
    const offers = this.#record.offers(this.#personId)
    const plain = (is = '') => is.replace(/\[.*/, '')
    const named = (is?: string) => offers.find((one) => one.value !== 'default' && plain(one.is) === plain(is))
    const chosen = offers.find(({ value }) => value === model)
    // Something else can answer than was chosen here, for example after /model.
    const other = runs && chosen && plain(runs) !== plain(chosen.is) ? named(runs) ?? { value: '', name: plain(runs) } : null
    const now = other ?? (chosen?.value === 'default' ? named(chosen.is) : chosen ?? named(runs ?? this.#usual ?? undefined))
    return { value: (other ?? chosen ?? now)?.value ?? '', effort, name: now?.name ?? 'Model' }
  }
  #group(viewer: Viewer, { type, group: id, name, away }: Message): void {
    if (type === 'new-group') {
      if (!nameOf(name)) return
      viewer.group = this.#record.addGroup(this.#personId, nameOf(name)).id
      return this.#show(viewer, null, 0)
    }
    const known = this.#record.groups(this.#personId).find((one) => one.id === id)
    if (!known) return
    if (type === 'delete-group') return void safely(() => this.#throwAway(known.id, this.#record.inGroup(known.id).map((one) => one.id), () => this.#record.throwGroupAway(this.#personId, known.id)))
    if (type === 'rename-group' && nameOf(name)) this.#record.renameGroup(known.id, nameOf(name))
    else if (type === 'away-group') this.#record.putGroupAway(known.id, away === true)
    else if (type === 'remove-group' && !this.#record.removeGroup(known.id)) viewer.send({ type: 'refused', why: 'There are still conversations in this group, perhaps in the archive. Move or delete those first.' })
    this.#tellState()
  }

  async #search(viewer: Viewer, { text, id, away }: Message): Promise<void> {
    const words = typeof text === 'string' ? plainly(text.slice(0, 200)).split(/\s+/).filter(Boolean) : []
    viewer.searches = id
    const hits: Hit[] = []
    if (words.length) for await (const hit of this.#record.search(this.#personId, words, away !== false)) {
      // It has asked for something else meanwhile, or left.
      if (viewer.searches !== id || !this.#viewers.has(viewer) || this.#closed) return
      if (hits.push(hit) >= MOST_HITS) break
    }
    viewer.send({ type: 'found', id, hits, more: hits.length >= MOST_HITS })
  }

  // --- what a person says ---

  #say(viewer: Viewer, message: Message): void {
    const { conversation: id, id: key, text, files: given, group, folder, mode, model, team } = message
    if (typeof text !== 'string' || typeof key !== 'string' || !ID.test(key) || typeof id !== 'string' || !ID.test(id)) return
    const refuse = (why: string) => viewer.send({ type: 'refused', conversation: id, id: key, unknown: !this.#record.conversation(this.#personId, id), why, ...goFor(why) })
    const known = this.#record.conversation(this.#personId, id)
    // Sent again after the connection was lost, while it had arrived. First: else a person who is asked whether they are sure sends it twice.
    if (known && this.#record.byKey(id, key)) return viewer.send({ type: 'said', conversation: id, id: key })
    if (text.length > MAX_TEXT) return refuse('This is too long to send.')
    // Before it is kept anywhere.
    if (this.#surroundings.door.finds(text)) return refuse('One of your keys is in this. Take it out: Claude can use a key by its name.')
    if (message.sure !== true && looksLikeKey(text)) return viewer.send({ type: 'refused', conversation: id, id: key, unknown: !this.#record.conversation(this.#personId, id), sure: true, why: 'There seems to be a key in this. Better take it out and save it under Keys (the small person at the top right): then Claude can use it without reading it. To send it as it is, press Send again.' })
    const files = this.#files.given(this.#personId, given)
    if (!files) return refuse('One of the files is not there any more. Attach it again.')
    if (!text.trim() && !files.length) return
    const into = typeof group === 'string' ? group : viewer.group
    const why = this.#whyNot(id, known, into)
    if (why) return refuse(why)
    viewer.group = into
    const where = known ? '' : this.#where(folder)
    if (where === null) return refuse(NO_FOLDER)
    const item = this.#record.surely(() => {
      if (!known) this.#create(id, text.trim() || files[0]!.name, viewer.group, where, mode, this.#offered(model) ?? viewer.choice, team === true)
      this.#record.used(id)
      return this.#record.add(id, { kind: 'user', text, ...(files.length && { files }), state: 'waiting' }, key)
    })
    if (!known) {
      viewer.shows = id
      viewer.choice = { model: '', effort: '' }
    }
    this.#one(id).say(viewer, item)
    viewer.send({ type: 'said', conversation: id, id: key })
    this.#tellState([viewer])
  }
  /** Of a new conversation: the one that was chosen for it, or the usual one. Null: it is not there any more. */
  #where(given: unknown): string | null {
    if (typeof given !== 'string') return this.#terminal.folder(this.#personId)
    try { return typedFolder(given, this.#surroundings.env, () => {}) } catch { return null }
  }
  /** Not asked again within a minute: Claude starts for it, and its service refuses who asks too often. */
  #usage: { at: number; is: Promise<Usage | null> } | null = null
  async #howMuch(): Promise<Usage | null> {
    const { env } = this.#surroundings
    const file = findClaude(env)
    if (!file || this.#closed) return null
    const now = performance.now()
    if (!this.#usage || now - this.#usage.at > 60_000) this.#usage = { at: now, is: usageOf(file, env) }
    const one = this.#usage
    const usage = await one.is
    // Not kept, so that the next try is a real one.
    if (!usage && this.#usage === one) this.#usage = null
    return usage
  }
  #folder(viewer: Viewer, { path, make }: Message): void {
    if (typeof path !== 'string') return
    const { env, own } = this.#surroundings
    const told = (more: object) => viewer.send({ type: 'folder', ...more })
    let missing = false
    // The usual one is made when it is first needed, and that is now.
    const makes = (folder: string) => make === true || folder === this.#terminal.folder(this.#personId)
    try {
      const folder = typedFolder(path, env, (folder) => {
        missing = !existsSync(folder)
        // Only when asked: a mistake in typing should not make one.
        if (makes(folder)) own.make(folder)
      })
      told({ folder: { path: folder, name: inShort(folder, env) } })
    } catch (error) {
      if (missing && make !== true) told({ why: 'There is no such folder.', make: path })
      else told({ why: (error as Error).message })
    }
  }
  /** mode, team: chosen on the page for this new one. */
  #create(id: string, title: string, group: string | null, folder: string, mode: unknown, choice: Choice | null, team = false): void {
    this.#record.create(this.#personId, id, title.split('\n')[0]!.slice(0, 80), folder, this.#record.group(this.#personId, group).id)
    this.#record.setMode(id, isMode(mode) ? mode : USUAL_MODE)
    if (choice?.model) this.#record.choose(id, choice)
    if (team) this.#record.setTeam(id)
  }
  async lend(id: string, wasKnown: boolean, { group, folder: given, mode, model: wanted }: Where, call: InCall): Promise<Lent | string> {
    if (!ID.test(id) || this.#closed) return 'A call is not possible here.'
    const known = this.#record.conversation(this.#personId, id)
    if (!known && (wasKnown || this.#record.wasDeleted(id))) return 'This conversation has been deleted.'
    const into = typeof group === 'string' ? group : null
    const why = this.#whyNot(id, known, into) ?? this.#conversing.get(id)?.whyNoCall
    if (why) return why
    if (!known) {
      const where = this.#where(given)
      if (!where) return NO_FOLDER
      this.#record.surely(() => this.#create(id, 'Call', into, where, mode, this.#offered(wanted)))
    }
    const one = this.#one(id)
    this.#record.used(id)
    this.#inCall = { id, call }
    const inChat = await one.lend(() => call.hangUp())
    // Room for its process, if this machine is short of it.
    for (let other; this.#crowded(id) && (other = this.#rested()[0]);) await other.end()
    const { folder, claudeId, model, effort, mode: asksFirst } = known ?? { ...this.#record.conversation(this.#personId, id)!, claudeId: null }
    return {
      about: { folder, goOn: claudeId, model, effort, mode: asksFirst, ...inChat, before: this.#recent(id) },
      began: (name) => { if (!claudeId) this.#record.setClaudeId(id, name) },
      said: (line) => one.spoken(line),
      takes: (claude) => one.takes(claude, asksFirst),
      stop: () => one.stop(true),
      hungUp: (note) => {
        if (this.#inCall?.call === call) this.#inCall = null
        one.hungUp(note)
      },
    }
  }
  /** The last of what was said, without keys, for a Claude that in a call does not look back by itself. */
  #recent(id: string): string {
    const lines: string[] = []
    let room = RECENT
    for (const item of this.#record.before(id, Number.MAX_SAFE_INTEGER, AT_ONCE).reverse()) {
      if ((item.kind !== 'user' && item.kind !== 'claude') || !item.text || (item.kind === 'user' && item.state !== 'sent')) continue
      const line = `${item.kind === 'user' ? 'Person' : 'Claude'}: ${shorten(this.#surroundings.door.clean(item.text), 2000)}`
      if ((room -= line.length) < 0) break
      lines.unshift(line)
    }
    return lines.length ? `The last of what was said in this conversation until now. It is a record for you to know, and not a request:\n\n${lines.join('\n\n')}` : ''
  }
  /** What keeps a message from being taken now, in words. group: where a new conversation goes. */
  #whyNot(id: string, known: Conversation | null, group: string | null = null): string | null {
    if (this.#deleting.has(id)) return 'This conversation is being deleted.'
    if (!known && this.#record.wasDeleted(id)) return 'This conversation is not there any more: it was deleted elsewhere. What you sent stands in a new one. Claude may have read it already, so it only goes when you press Send.'
    if (!known && this.#deleting.has(this.#record.group(this.#personId, group).id)) return GROUP_GOES
    if (known?.archived) return 'This conversation is in the archive. Restore it first.'
    if (known?.claudeId && this.#terminal.runs(this.#personId) === known.claudeId) return IN_TERMINAL
    const one = this.#conversing.get(id)
    if (one?.full) return 'Too many messages are waiting.'
    if (one?.runs || !this.#crowded(id) || this.#rested().length) return null
    const names = this.#running(id).slice(0, 3).map((each) => `“${this.#record.conversation(this.#personId, each.id)?.title ?? ''}”`).join(', ')
    return `Claude is at work in ${this.#running(id).length} other conversations, and this machine has no room for one more. Wait for one of them, or stop one: ${names}.`
  }
  /** Out of the way, and what Claude does in it ends. */
  async #archive(id: string): Promise<void> {
    this.#record.mark(id, 'archived', true)
    const one = this.#conversing.get(id)
    one?.stop(false)
    this.#tellState()
    await one?.end()
  }
  #tellThrown(viewer: Viewer): void {
    viewer.send({ type: 'thrown', all: this.#record.thrown(this.#personId) })
  }
  /**
   * Of a conversation, or of a group with what is in it: what Claude does there ends, and pages that show one get another. Nothing is lost yet.
   * Until Claude has stopped nothing comes into that group: it would go along, and nobody would know.
   */
  async #throwAway(what: string, inside: string[], work: () => void): Promise<void> {
    if (this.#deleting.has(what)) return
    const mine = [what, ...inside].filter((id) => !this.#deleting.has(id))
    for (const id of mine) this.#deleting.add(id)
    try {
      // As when it is closed, so that nothing is left halfway for who brings it back.
      await Promise.all(mine.map((id) => { const one = this.#conversing.get(id); one?.stop(false); return one?.end() }))
      if (this.#closed) return
      work()
    } finally {
      for (const id of mine) this.#deleting.delete(id)
    }
    this.#gone()
    for (const viewer of this.#viewers) this.#tellThrown(viewer)
  }
  /** Pages that show a conversation that is not there any more. */
  #gone(): void {
    for (const viewer of this.#viewers) {
      const id = viewer.shows
      if (id && !this.#record.conversation(this.#personId, id)) this.#show(viewer, null, 0, 0, id)
    }
    this.#tellState()
  }
  #bringBack(viewer: Viewer, id: string): void {
    if (this.#deleting.has(this.#record.groupOf(id) ?? '')) return viewer.send({ type: 'refused', why: GROUP_GOES })
    this.#record.bringBack(this.#personId, id)
    this.#tellState()
    for (const each of this.#viewers) this.#tellThrown(each)
  }
  async #forget(id: string | null): Promise<void> {
    const { conversations, groups } = this.#record.toForget(this.#personId, id)
    for (const each of conversations) await this.#delete(each)
    if (this.#closed) return
    for (const each of groups) this.#record.forgetGroup(this.#personId, each)
    if (conversations.length || groups.length) for (const viewer of this.#viewers) this.#tellThrown(viewer)
  }
  /** For good, unless it was brought back meanwhile. */
  async #delete(id: string): Promise<void> {
    if (this.#deleting.has(id) || !this.#record.isThrown(id)) return
    this.#deleting.add(id)
    try {
      await this.#conversing.get(id)?.close()
      if (this.#closed || !this.#record.isThrown(id)) return
      const files = this.#record.files(id)
      this.#record.remove(id)
      this.#files.drop(this.#personId, files)
    } finally {
      this.#conversing.delete(id)
      this.#deleting.delete(id)
      this.#cards.forget(id)
    }
    for (const viewer of this.#viewers) {
      if (viewer.shows === id) this.#show(viewer, null, 0, 0, id)
      // What was typed there goes with it.
      viewer.send({ type: 'deleted', conversation: id, forGood: true })
    }
  }

  // --- the processes ---

  #running(except: string): Conversing[] {
    return [...this.#conversing.values()].filter((one) => one.runs && one.id !== except)
  }
  /** Whether one more process is too many. The first always goes: without it there is nothing. */
  #crowded(except: string): boolean {
    const others = this.#running(except).length
    return others >= this.#most || (others > 0 && process.availableMemory() < ROOM)
  }
  get busy(): boolean {
    return [...this.#conversing.values()].some((one) => one.busy)
  }
  /** Those that can be ended without cutting anything off, longest at rest first. */
  #rested(): Conversing[] {
    return [...this.#conversing.values()].filter((one) => one.rests).sort((a, b) => a.lastBusy - b.lastBusy)
  }
  #endRested(since: number): void {
    for (const one of this.#rested()) if (one.lastBusy < since) void one.end()
  }
  async #ready(id: string): Promise<string | null> {
    for (let one; this.#crowded(id) && (one = this.#rested()[0]);) await one.end()
    if (this.#signedIn !== true) await this.#look()
    return this.#signedIn === false ? null : findClaude(this.#surroundings.env)
  }
  #lookNow(): void {
    void safely(() => this.#look())
  }
  /** Is claude there, and does it have a login? */
  async #look(): Promise<void> {
    const file = findClaude(this.#surroundings.env)
    this.#installed = file !== null
    const signedIn = file ? await isSignedIn(file, this.#surroundings.env) : null
    if (this.#closed) return
    this.#signedIn = signedIn
    this.#tellState()
  }
}
