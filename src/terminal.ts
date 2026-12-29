/**
 * A way to talk to Claude: the ordinary interactive `claude` in a terminal, shown on the page.
 * One conversation per person. It belongs to the server, not to a page: pages come and go, and
 * several can look at the same time. What passes through is kept in memory only and never logged.
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { claudeArgs, claudeEnv, findClaude, isSignedIn, lastConversation, type Env } from './claude.ts'
import type { Door } from './door.ts'
import type { Live, Message, Page, Visit } from './live.ts'
import { Messages, type Sender, type Returned } from './messages.ts'
import { startInTerminal, type Running } from './pty.ts'
import { inShort, trustOwn, typedFolder, type OwnFolders } from './own-folders.ts'
import { Screen, type Size } from './screen.ts'
import type { Doing } from './status.ts'
import type { Store } from './store.ts'
import { settingArgs, showSetting, type Setting } from './voice-setting.ts'

export interface Surroundings {
  env: Env
  umask: number
  own: OwnFolders
}
/** For a Claude with tools: what those say goes past the door, where keys are taken out. */
export interface Guarded extends Surroundings { door: Door }

/** How far a page may be behind before it gets a fresh copy of the screen instead of all output. */
const MAX_BEHIND = 512 * 1024
/** Output that is not on our own copy of the screen yet. */
const MAX_WAITING = 1024 * 1024
const PERSON_DOES = new Set<unknown>(['input', 'say', 'now', 'cancel', 'change', 'start', 'stop', 'again', 'folder'])

export interface InTerminal extends Live {
  /** The folder this person chose for Claude. */
  folder(personId: string): string
  /** Claude's name for the conversation that is open in the terminal now, if any. */
  runs(personId: string): string | null
}
export function terminal(store: Store, surroundings: Guarded): InTerminal {
  const conversations = new Map<string, Conversation>()
  const settings = new Map<string, Conversation>()
  const from = (all: Map<string, Conversation>, personId: string) => {
    let conversation = all.get(personId)
    if (!conversation) all.set(personId, conversation = new Conversation(store, personId, surroundings, all === settings))
    return conversation
  }
  const of = (personId: string) => from(conversations, personId)
  return {
    visit: (personId, page) => {
      let visit = of(personId).visit(page)
      return {
        receive: (message) => {
          if (message.type !== 'setting') return visit.receive(message)
          // The same page, but with Claude's settings and not with the person's own conversation, which goes on.
          visit.left()
          visit = from(settings, personId).visit(page)
          // The page says this at every connection.
          return false
        },
        left: () => visit.left(),
      }
    },
    folder: (personId) => of(personId).folder(),
    runs: (personId) => of(personId).runs(),
    busy: () => [...conversations.values()].some((conversation) => conversation.busy),
    recheck: () => { for (const conversation of conversations.values()) conversation.recheck() },
    close: async () => { await Promise.all([...conversations.values(), ...settings.values()].map((conversation) => conversation.close())) },
  }
}

interface Viewer extends Page {
  /** Sent, and not yet reported as shown. Null until it has a first copy. */
  behind: number | null
  /** Skipping output; gets a fresh copy when it has shown what it has. */
  skipping: boolean
}
class Conversation {
  #store: Store
  #note: string
  /** Where Claude writes which conversation it is in. */
  #report: string
  #env: Env
  #umask: number
  #own: OwnFolders
  #door: Door
  #viewers = new Set<Viewer>()
  #screen: Screen | null = null
  #running: Running | null = null
  #status: 'off' | 'running' | 'stopping' | 'ended' = 'off'
  /** Counts the starts, so that a button pressed on an old state does nothing. */
  #run = 0
  #doing: Doing = 'unknown'
  #waiting = 0
  /** How far this run is: nothing said yet, its first question, or past that. Also past once somebody types. */
  #begin: 'new' | 'asks' | 'past' = 'past'
  #size: Size = { cols: 80, rows: 24 }
  /** Of the Claude that runs now. */
  #messages: Messages | null = null
  /** Not sent, and nobody was there to give it back to. */
  #returned: { text: string; why: Returned }[] = []
  #installed = false
  #signedIn: boolean | null = null
  #whenEnded: (() => void)[] = []
  #closed = false
  /** For Claude's setting about voice, and nothing else. Null: an ordinary conversation. */
  #setting: Setting | null
  #typed = false
  #leaving: NodeJS.Timeout | undefined

  constructor(store: Store, personId: string, { env, umask, own, door }: Guarded, setting = false) {
    this.#setting = setting ? 'opening' : null
    this.#store = store
    this.#note = `terminal:${personId}`
    this.#report = join(store.folder, `conversation-${personId}.json`)
    this.#env = env
    this.#umask = umask
    this.#own = own
    this.#door = door
  }

  visit(page: Page): Visit {
    const viewer: Viewer = { ...page, behind: null, skipping: false }
    this.#viewers.add(viewer)
    this.#sendCopy(viewer)
    this.#installed = findClaude(this.#env) !== null
    this.#tellState([viewer])
    if (this.#messages) this.#messages.tell(viewer)
    else viewer.send({ type: 'waiting', asks: false, messages: [] })
    for (const each of this.#returned.splice(0)) viewer.send({ type: 'back', ...each })
    void this.#look()
    clearTimeout(this.#leaving)
    if (this.#setting && !this.#running) this.#start(viewer, false)
    return {
      receive: (message) => {
        this.#receive(viewer, message)
        return PERSON_DOES.has(message.type)
      },
      left: () => {
        this.#viewers.delete(viewer)
        // Nobody comes back to this later. A page can lose its connection for a moment.
        if (this.#setting && !this.#viewers.size) this.#leaving = setTimeout(() => { if (this.#running) this.#stop() }, 20_000).unref()
      },
    }
  }

  recheck(): void {
    this.#messages?.recheck()
  }
  runs(): string | null {
    return this.#running ? lastConversation(this.#report) : null
  }

  async close(): Promise<void> {
    this.#closed = true
    if (this.#running) await new Promise<void>((done) => {
      this.#whenEnded.push(done)
      this.#stop()
    })
    this.#screen?.dispose()
  }

  #receive(viewer: Viewer, message: Message): void {
    const { type, data, id, bytes, cols, rows, run, goOn, path } = message
    if (type === 'shown' && typeof bytes === 'number') this.#shown(viewer, bytes)
    // Sent by the page someone is using: the terminal takes the size of the device last used.
    else if (type === 'size') {
      const between = (value: unknown, low: number, high: number) => Math.min(high, Math.max(low, Math.floor(Number(value)) || low))
      this.#resize({ cols: between(cols, 20, 300), rows: between(rows, 5, 150) })
    }
    else if (type === 'look') void this.#look()
    // Below: only if the page saw the current state.
    else if (run !== this.#run) this.#tellState([viewer])
    else if (type === 'input' && typeof data === 'string') this.#input(data)
    else if (type === 'say' && typeof data === 'string') this.#messages?.say(viewer, data, id, message.anyway === true)
    else if (type === 'now') this.#messages?.now(id)
    else if (type === 'cancel') this.#messages?.cancel(id)
    else if (type === 'change') {
      // Null when it has just gone, or another device has it.
      const text = this.#messages?.cancel(id) ?? null
      viewer.send({ type: 'changing', id, text })
    }
    else if (type === 'start') this.#start(viewer, goOn === true)
    else if (type === 'stop') this.#stop()
    else if (type === 'again') {
      this.#whenEnded.push(() => this.#start(viewer, false))
      this.#stop()
    }
    else if (type === 'folder' && typeof path === 'string') this.#chooseFolder(viewer, path)
  }

  // --- starting and stopping ---

  /** Is claude there, and does it have a login? Only when that matters. */
  async #look(): Promise<void> {
    if (this.#running || this.#closed) return
    const file = findClaude(this.#env)
    this.#installed = file !== null
    const signedIn = file ? await isSignedIn(file, this.#env) : null
    if (this.#closed) return
    this.#signedIn = signedIn
    this.#tellState()
  }

  #start(viewer: Viewer, goOn: boolean): void {
    if (this.#running || this.#closed) return
    const file = findClaude(this.#env)
    this.#installed = file !== null
    if (!file) return this.#tellState()
    const folder = this.folder()
    const pass = this.#door.pass(this.#env)
    try {
      this.#own.make(folder)
      const screen = new Screen(this.#size, (answer) => { if (this.#screen === screen) this.#running?.write(answer) },
        (doing) => {
          messages.status(doing)
          if (this.#screen !== screen) return
          this.#doing = doing
          // Its question about the folder comes before anything else it says, so only the first can be that.
          const first = this.#begin === 'new'
          if (first || doing !== 'blocked') this.#begin = doing === 'blocked' ? 'asks' : 'past'
          if (first && doing === 'blocked') void this.#trust(folder, screen)
        })
      const messages = new Messages({
        screen,
        write: (data) => { if (this.#messages === messages) this.#running?.write(data) },
        goesOn: () => this.#messages === messages && this.#status === 'running',
        everyone: (message) => { for (const viewer of this.#viewers) viewer.send(message) },
        back: (from, text, why) => this.#giveBack(from, text, why),
      })
      const running = startInTerminal(
        { file, args: this.#setting ? settingArgs : claudeArgs(goOn ? lastConversation(this.#report) : null, this.#report, pass.settings), folder, env: { ...claudeEnv(this.#env), ...pass.env, PWD: folder }, umask: this.#umask, ...this.#size },
        (data) => this.#output(screen, data),
        () => { pass.end(); this.#ended(screen) })
      const before = this.#screen
      this.#screen = screen
      before?.dispose()
      this.#running = running
      this.#messages = messages
      this.#begin = 'new'
    } catch (error) {
      pass.end()
      console.error('Claude could not be started:', (error as Error).message)
      viewer.send({ type: 'problem', text: `Claude could not be started in ${folder}. Choose another folder.` })
      return
    }
    this.#run++
    this.#doing = 'unknown'
    this.#waiting = 0
    this.#status = 'running'
    if (this.#setting) this.#shows(this.#screen!)
    else this.#save(folder)
    for (const each of this.#viewers) this.#sendCopy(each)
    this.#tellState()
  }

  get busy(): boolean {
    return this.#running !== null && (this.#doing === 'working' || this.#doing === 'blocked')
  }
  #stop(): void {
    if (!this.#running) {
      this.#afterEnd()
      return
    }
    this.#status = 'stopping'
    this.#endMessages()
    this.#running.stop()
    this.#tellState()
  }

  #ended(screen: Screen): void {
    // After its last words are on the screen.
    screen.write('', () => {
      if (this.#screen !== screen) return
      this.#running = null
      this.#status = 'ended'
      this.#endMessages()
      this.#tellState()
      if (screen.gone) for (const viewer of this.#viewers) viewer.send({ type: 'problem', text: 'Claude was stopped: something it printed kept its screen busy for too long.' })
      void this.#look()
      this.#afterEnd()
    })
  }
  #endMessages(): void {
    this.#messages?.end()
    this.#messages = null
  }
  #giveBack(from: Sender, text: string, why: Returned): void {
    const here = [...this.#viewers].filter((viewer) => viewer.here())
    const to = here.find((viewer) => viewer === from) ?? here[0]
    if (to) to.send({ type: 'back', text, why })
    else this.#returned.push({ text, why })
  }
  #afterEnd(): void {
    for (const next of this.#whenEnded.splice(0)) next()
  }

  /** Says that a folder of our own is trusted, unless somebody types already. */
  async #trust(folder: string, screen: Screen): Promise<void> {
    const goesOn = () => this.#screen === screen && this.#running !== null && this.#begin === 'asks'
    const terminal = { shown: async () => await screen.text() ?? '', write: (keys: string) => this.#running?.write(keys), goesOn }
    // It says that it asks before the question stands there.
    // On a very low screen the folder's name is cut short; it can become higher.
    for (const end = performance.now() + 60_000; goesOn() && this.#own.is(folder) && performance.now() < end; await new Promise((next) => setTimeout(next, 50)))
      if (await trustOwn(this.#own, folder, terminal, end - performance.now()) !== 'elsewhere') this.#begin = 'past'
  }

  #shows(screen: Screen): void {
    this.#typed = false
    this.#setting = 'opening'
    void showSetting({
      shown: async () => await screen.text() ?? '', write: (keys) => this.#running?.write(keys),
      goesOn: () => this.#screen === screen && this.#status === 'running', typed: () => this.#typed,
    }, (now) => {
      this.#setting = now
      this.#tellState()
    })
  }

  // --- the folder ---

  folder(): string {
    if (this.#setting) return this.#own.dictation
    const saved = this.#store.note(this.#note)
    return saved ? JSON.parse(saved).folder : this.#own.workspace
  }
  #save(folder: string): void {
    this.#store.setNote(this.#note, JSON.stringify({ folder }))
  }
  #chooseFolder(viewer: Viewer, typed: string): void {
    if (this.#running) return
    const refuse = (text: string) => viewer.send({ type: 'problem', text })
    let folder
    try {
      folder = typedFolder(typed, this.#env, (folder) => this.#own.make(folder))
    } catch (error) {
      return refuse((error as Error).message)
    }
    if (folder !== this.folder()) {
      this.#save(folder)
      rmSync(this.#report, { force: true })
    }
    this.#tellState()
  }

  // --- what pages see ---

  #tellState(to: Iterable<Viewer> = this.#viewers): void {
    const folder = this.folder()
    const state = {
      type: 'state', status: this.#status, run: this.#run, begun: lastConversation(this.#report) !== null,
      folder: inShort(folder, this.#env),
      installed: this.#installed || this.#running !== null, signedIn: this.#signedIn, setting: this.#setting,
    }
    for (const viewer of to) viewer.send(state)
  }

  #output(screen: Screen, data: string): void {
    this.#waiting += data.length
    if (this.#waiting > MAX_WAITING) this.#running?.pause()
    // Pages get it at the moment it is on our copy, so a copy plus what follows is always complete.
    screen.write(data, (shown) => {
      this.#waiting -= data.length
      if (this.#waiting < MAX_WAITING / 4) this.#running?.resume()
      if (this.#screen !== screen) return
      if (shown) for (const viewer of this.#viewers) this.#pass(viewer, shown)
      // Without a copy there is nothing to show to a page that comes, so it does not go on.
      if (shown === null && this.#status === 'running') this.#stop()
    })
  }
  #pass(viewer: Viewer, data: string): void {
    if (viewer.behind === null || viewer.skipping) return
    if (viewer.behind + data.length > MAX_BEHIND) {
      viewer.skipping = true
      return
    }
    viewer.behind += data.length
    viewer.send({ type: 'output', data })
  }
  #shown(viewer: Viewer, bytes: number): void {
    if (viewer.behind === null || !(bytes > 0)) return
    viewer.behind = Math.max(0, viewer.behind - bytes)
    if (viewer.skipping && viewer.behind === 0) this.#sendCopy(viewer)
  }
  #sendCopy(viewer: Viewer): void {
    const screen = this.#screen
    if (!screen) return
    viewer.behind = null
    screen.copy((copy) => {
      if (this.#screen !== screen || !this.#viewers.has(viewer)) return
      viewer.behind = copy.data.length
      viewer.skipping = false
      viewer.send({ type: 'screen', ...copy })
    })
  }

  #resize(size: Size): void {
    if (size.cols === this.#size.cols && size.rows === this.#size.rows) return
    this.#size = size
    const screen = this.#screen
    if (!screen) return
    this.#running?.resize(size.cols, size.rows)
    screen.resize(size, () => {
      if (this.#screen !== screen) return
      for (const viewer of this.#viewers) if (viewer.behind !== null && !viewer.skipping) viewer.send({ type: 'size', ...size })
    })
  }

  // --- what a person types ---

  /** The keys: at once, for what the person sees now. Waiting, one could answer a later question. */
  #input(data: string): void {
    this.#begin = 'past'
    this.#typed = true
    this.#running?.write(data)
  }
}
