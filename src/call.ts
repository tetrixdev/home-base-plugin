/**
 * A call with Claude Code itself: its own `/voice call`, in the conversation that is given. What was
 * said and done is read from the record Claude keeps of its conversations. To the chat it is the
 * process behind the conversation, like the one of `claude-stream.ts`: what is asked aloud is carried
 * out, what Claude asks the person goes to the page, and it goes on after the voice has hung up.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { CallHooks } from './call-hooks.ts'
import { asInChat, type Frame, type InChat, type Rule, type Talking } from './claude-stream.ts'
import { ClaudeTerminal, Trouble, type Language } from './claude-terminal.ts'
import { homeOf } from './claude.ts'
import type { Found } from './sound-programs.ts'
import type { Surroundings } from './terminal.ts'

/**
 * Typed once the call stands, because the voice only knows what is typed during it. What stood in
 * the conversation or in Claude's instructions before, it does not (0 of 10 answers right; this way 10 of 10).
 */
const TOLD = 'Written by the program that connects this call, as background and not as a request. The person now talks with you by voice, from a web page that shows this conversation. When something waits for their approval or their choice, that page shows it with buttons: point them to that.'
const ANSWER = 'Reply with only: I know what we talked about.'
/** The setting of Claude Code that it names, in any language, when it may not carry out what was said. */
const REFUSED = /Voice requests while locked/i

export type State = 'starting' | 'listening' | 'thinking' | 'speaking'
export interface Line { key: string; who: 'person' | 'claude'; text: string }
/** What was said that Claude Code took for a request of the person, and began with. lines: the keys of what was said. */
export interface Request { lines: string[]; text: string }
export interface About extends InChat {
  file: string
  folder: string
  /** Claude's own name for the conversation to go on with. Null: a new one. */
  goOn: string | null
  language: Language
  model: string
  effort: string
  /** When Claude asks first. Empty: as the person has set it in Claude. */
  mode: string
  /** What was said in it until now, as far as Claude is told that. */
  before: string
}
export interface Hears {
  state(state: State): void
  sound(sound: Buffer): void
  said(line: Line): void
  /** At once, while `said` can wait until Claude's work is done. */
  heard(text: string): void
  /** Claude Code did not do it, because it cannot tell whether this machine is locked. */
  refused(): void
  /** Part of what the person said is lost, because the computer stood still. */
  missed(): void
  /** Claude ended the call. What it does can go on. */
  over(why: string): void
}
/** What goes on in the conversation, for the chat. */
export interface Work {
  /** Claude begins: with what was asked aloud, or by itself (null). */
  begins(request: Request | null): void
  heard(frame: Frame): void
  /** Its process is gone. Empty: as we wanted. */
  ended(lastWords: string): void
}
const STATE = /Call · (connecting|listening|thinking|speaking)/
const CANNOT = /no microphone found|\/voice (needs|isn.t)|voice (mode|calls?) (needs|isn.t|is not)|call failed/i
const ESCAPE = '\x1b'
const EMPTY_BOX = '\x15'
/** Ctrl+X and h: Claude Code's own key for it, which also works while there is no box to type in. */
const HANG_UP = '\x18h'
const LOOK = 40
const READ = 300
/** The line can be away for a moment while the screen is drawn again. */
const AWAY = 1500
/** Speech further ahead than this is dropped: it would be heard later and later. */
const MOST_AHEAD = 100
/** When the sound server stands still, what is said waits this long and is heard later. An older question is better asked again. */
const MOST_WAITS = 10_000
/** What was asked just before hanging up takes this long to become a request (0.7 s was seen). */
const LAST_WORDS = 1200
/** Claude gets this long to stop its work before its process ends. */
const PATIENCE = 3000
const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other)

export class Call implements Talking {
  readonly claudeId: string
  /** Who shows what is done. Nobody: it is only tried whether calling works. */
  work: Work | null = null
  #about: About
  #hears: Hears
  #claude: ClaudeTerminal
  #hooks: CallHooks
  #rows: Rows
  #surroundings: Surroundings
  #state: State = 'starting'
  /** It was connected once. */
  #stands = false
  /** Claude has been told what came before, so what it does from now on is work. */
  #told = false
  #turn = false
  #interrupted = false
  /** Since when Claude says that it is at rest. */
  #restsSince = 0
  #heard = ''
  #asked = new Map<string, Frame>()
  #granted: Rule[] = []
  /** To give along with the next yes. */
  #grants: Rule[] = []
  #tasks = new Map<string, number>()
  #timers: NodeJS.Timeout[] = []
  #hangingUp: Promise<void> | null = null
  #closing: Promise<void> | null = null

  constructor(about: About, programs: Found, surroundings: Surroundings, hears: Hears) {
    this.#about = about
    this.#surroundings = surroundings
    this.#hears = hears
    this.claudeId = about.goOn ?? randomUUID()
    this.#rows = new Rows(join(surroundings.env.CLAUDE_CONFIG_DIR || join(homeOf(surroundings.env), '.claude'), 'projects'), this.claudeId)
    this.#claude = new ClaudeTerminal(programs, () => {
      if (this.#closing) return
      if (!this.#hangingUp) this.#hears.over('Claude stopped, so the call has ended.')
      void this.#close('It stopped by itself.')
    }, () => {
      // Only the voice: what Claude is doing goes on.
      if (!this.#hangingUp && !this.#closing) this.#hears.over('The sound on the server stopped, so the call has ended.')
    })
    this.#hooks = new CallHooks(this.#claude.room.folder, {
      asks: (id, { tool_name, tool_input, permission_suggestions, agent_id }) => {
        this.#asked.set(id, { tool_name, tool_input })
        this.#tell({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name, input: tool_input, permission_suggestions, agent_id } })
      },
      gone: (id) => {
        this.#asked.delete(id)
        this.#tell({ type: 'control_cancel_request', request_id: id })
      },
      rests: (input) => {
        const tasks = (Array.isArray(input.background_tasks) ? input.background_tasks : []).filter(({ status }: Frame) => !/completed|failed|killed|stopped/.test(status))
        const begun = new Map(tasks.map(({ id }: Frame) => [id, this.#tasks.get(id) ?? Date.now()]))
        this.#tasks = begun as Map<string, number>
        this.#tell({ type: 'system', subtype: 'background_tasks_changed', tasks: tasks.map(({ id, type, description }: Frame) => ({ task_id: id, task_type: type === 'subagent' ? 'local_agent' : type, description, start_time: begun.get(id) })) })
        this.#tell({ type: 'control_request', request: { subtype: 'hook_callback', input } })
      },
    })
  }

  /** Until Claude listens. What is said before that is lost to it. */
  async start(trusts: (folder: string) => Promise<boolean>): Promise<void> {
    const { file, folder, goOn, language, model, effort, mode, before, roles } = this.#about
    const claude = this.#claude
    this.#surroundings.own.make(folder)
    const { settings, args } = asInChat(this.#about)
    await this.#hooks.open()
    await claude.start({
      file, args: [goOn ? '--resume' : '--session-id', this.claudeId, ...args, '--settings', JSON.stringify({
        ...settings, language, voice: { enabled: true, mode: 'hold', autoSubmit: false }, hooks: { ...settings.hooks, ...this.#hooks.settings }, ...(effort && effort !== 'default' && { effortLevel: effort }),
      }), ...(model ? ['--model', model] : []), ...(mode ? ['--permission-mode', mode] : []), ...(roles ? ['--agents', JSON.stringify(roles)] : [])], folder, env: this.#about.env, surroundings: this.#surroundings,
    }, trusts)
    claude.room.listen((sound) => { if (!this.#hangingUp) this.#hears.sound(sound) })
    await claude.command('/voice call')
    await claude.until(async () => {
      if (await this.#look()) return true
      const why = (await claude.news()).find((line) => CANNOT.test(line))
      if (why) throw new Trouble(`Claude cannot call now. It says: ${why.replace(/^[^\p{L}/]+/u, '').trim()}`)
      return false
    }, 20_000, 'Claude did not take the call. Try again.')
    this.#stands = true
    this.#watch()
    // They can speak meanwhile.
    if (before) {
      await claude.message([TOLD, before, ANSWER].join('\n\n'))
      // Once it has the message it knows. An answer would be talked about aloud, and speech over that is lost.
      await claude.pause(300)
      claude.write(ESCAPE)
      await claude.pause(300)
      // Claude puts a message that was stopped back in its box.
      claude.write(EMPTY_BOX)
      await claude.pause(200)
    }
    this.#read()
    this.#told = true
  }
  #watch(): void {
    let seen = performance.now()
    let looking = false
    this.#timers = [setInterval(() => {
      if (looking) return
      looking = true
      void this.#look().then((there) => {
        looking = false
        if (there || this.#hangingUp) seen = performance.now()
        else if (performance.now() - seen > AWAY) this.#hears.over('Claude ended the call.')
      })
    }, LOOK), setInterval(() => {
      this.#read()
      this.#mayRest()
      void this.#listens()
    }, READ)]
  }
  /** Whether there is a call. The first time: whether it is connected. */
  async #look(): Promise<boolean> {
    const said = STATE.exec((await this.#claude.parts()).below)?.[1]
    if (!said) return false
    const now = said === 'connecting' ? 'starting' : said as State
    if (now !== this.#state) this.#hears.state(this.#state = now)
    return this.#stands || now !== 'starting'
  }
  /** What it heard stands on its screen at once, from the very left, in lines as wide as the screen. */
  async #listens(): Promise<void> {
    const lines = await this.#claude.news()
    const at = lines.findLastIndex((line) => line.startsWith('User (voice): '))
    if (at < 0) return
    let end = at + 1
    while (lines[end - 1]!.length > 90 && /^[^\s●❯·✻⎿─]/.test(lines[end] ?? '') && !/^\w+ \(voice\): /.test(lines[end]!)) end++
    const text = lines.slice(at, end).join(' ').slice('User (voice): '.length)
    if (text !== this.#heard) this.#hears.heard(this.#heard = text)
  }
  hear(sound: Buffer): void {
    const { room } = this.#claude
    if (this.#state === 'starting' || this.#hangingUp) return
    if (room.waits > MOST_WAITS) this.#hears.missed()
    else if (room.ahead < MOST_AHEAD) room.say(sound)
  }

  // --- what it does ---

  #tell(frame: Frame): void {
    this.work?.heard(frame)
  }
  #begins(request: Request | null): void {
    // Something new is proof that what was stopped is over, also when it was at rest for less than #mayRest wants.
    if (this.#interrupted) this.#rests()
    this.#turn = true
    this.#restsSince = 0
    this.work?.begins(request)
  }
  #rests(): void {
    if (!this.#turn) return
    this.#turn = false
    // What was stopped can stand in the box again, and would come before the next command.
    if (this.#interrupted) this.#claude.write(EMPTY_BOX)
    this.#interrupted = false
    this.#tell({ type: 'result', subtype: 'success' })
  }
  /** A turn that was cut off has no end in the record. Claude Code also says itself that it is at rest. */
  #mayRest(): void {
    const now = performance.now()
    if (!this.#turn || !['idle', 'done', 'error'].includes(this.#claude.doing)) this.#restsSince = 0
    else if (!this.#restsSince) this.#restsSince = now
    else if (now - this.#restsSince > (this.#interrupted ? 500 : 3000)) this.#rests()
  }
  #read(): void {
    for (const row of this.#rows.read()) {
      const line = lineOf(row)
      if (line) {
        if (line.who === 'claude' && REFUSED.test(line.text)) this.#hears.refused()
        this.#hears.said(line)
      } else if (this.#told && !row.isSidechain) this.#row(row)
    }
  }
  /** Rows have the same words in them as the lines of `claude -p`. */
  #row(row: Frame): void {
    const { type, subtype, message, spokenOnCall, permissionMode } = row
    const content = message?.content
    if (type === 'system' && subtype === 'turn_duration') this.#rests()
    else if (type === 'system' && subtype === 'compact_boundary') this.#tell({ type, subtype })
    else if (type === 'user' && spokenOnCall && typeof content === 'string') {
      this.#begins({ lines: (Array.isArray(spokenOnCall.lineUuids) ? spokenOnCall.lineUuids : []).map((uuid: unknown) => `voice ${uuid}`), text: content })
      this.#tell({ type: 'system', subtype: 'status', permissionMode })
    } else if (type === 'user' && Array.isArray(content) && content.some((part: Frame) => part?.type === 'tool_result')) {
      this.#tell({ type, message, tool_use_result: row.toolUseResult })
      this.#tell({ type: 'system', subtype: 'status', status: 'requesting' })
    } else if (type === 'assistant') {
      if (!this.#turn) this.#begins(null)
      this.#tell({ type, message, thinking_duration_ms: row.thinkingDurationMs, ...(row.isApiErrorMessage && { error: row.error ?? 'unknown' }) })
    }
  }

  // --- as the process behind the conversation ---

  answer(id: string, response: Frame): void {
    const asked = this.#asked.get(id)
    this.#asked.delete(id)
    const { updatedInput, ...decision } = response
    const grants = decision.behavior === 'allow' ? this.#grants.splice(0) : []
    this.#granted.push(...grants)
    this.#hooks.answer(id, {
      ...decision,
      // Given only when it says something, such as the answers to a question. A plan needs it, also unchanged.
      ...(updatedInput && (!same(updatedInput, asked?.tool_input) || asked?.tool_name === 'ExitPlanMode') && { updatedInput }),
      ...(grants.length && { updatedPermissions: [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: grants }] }),
    })
  }
  /** Only more, and along with an answer: a hook has no other way. */
  async allow(rules: Rule[]): Promise<boolean> {
    if (this.#granted.some((one) => !rules.some((rule) => same(rule, one)))) return false
    this.#grants = rules.filter((rule) => !this.#granted.some((one) => same(rule, one)))
    return true
  }
  async interrupt(): Promise<Frame | null> {
    this.#interrupted = true
    this.#restsSince = 0
    this.#asked.clear()
    this.#hooks.answerAll({ behavior: 'deny', message: 'The person stopped you.', interrupt: true })
    this.#claude.write(ESCAPE)
    return {}
  }
  stop(): void {
    if (!this.#hangingUp && !this.#closing) this.#hears.over('Claude did not stop its work, so the call has ended too.')
    void this.close()
  }
  // What Claude Code only does for a program that talks with it in lines, not on a screen.
  readonly started = Promise.resolve(null)
  say(): void {}
  endTask(): void {}
  async unsay(): Promise<boolean> { return false }
  async mode(): Promise<string | null> { return null }
  async ask(): Promise<Frame | null> { return null }

  // --- the end ---

  /** Only the voice. Resolves when what was asked last is known; what Claude does goes on. */
  hangUp = (): Promise<void> => this.#hangingUp ??= (async () => {
    // First: what follows can already ask for it again.
    await null
    if (!this.#stands || this.#claude.ended) return
    if (!await this.#silences()) void this.#silencesLater()
    await this.#claude.pause(LAST_WORDS)
    this.#read()
  })()
  async #silences(): Promise<boolean> {
    const claude = this.#claude
    const gone = async () => !STATE.test((await claude.parts()).below)
    try {
      if (await gone()) return true
      claude.write(HANG_UP)
      if (await claude.until(gone, 1000, '').then(() => true, () => false)) return true
      if ((await claude.parts()).asks) return false
      claude.write(EMPTY_BOX)
      await claude.command('/voice hangup')
      await claude.until(gone, 2500, 'It did not hang up')
      return true
    } catch { return claude.ended }
  }
  /** It asks something, so nothing can be typed. It hears only silence until then. */
  async #silencesLater(): Promise<void> {
    while (!this.#closing && !this.#claude.ended) {
      await this.#claude.pause(1000)
      if (!(await this.#claude.parts()).asks && await this.#silences()) return
    }
  }
  /** All of it. Resolves when nothing is left and all that was said and done has been told. */
  close = (): Promise<void> => this.#close('')
  #close(lastWords: string): Promise<void> {
    return this.#closing ??= (async () => {
      await null
      const claude = this.#claude
      if (this.#turn && !claude.ended) {
        // First neatly: ended by a signal, Claude would go on with the cut-off work next time.
        void this.interrupt()
        await claude.until(() => { this.#read(); this.#mayRest(); return !this.#turn }, PATIENCE, '').catch(() => {})
      }
      await this.hangUp()
      this.#timers.forEach(clearInterval)
      this.#hooks.close()
      await claude.close()
      this.#read()
      this.work?.ended(lastWords)
    })()
  }
}

/** What is said and done from now on, from Claude's own record of one conversation. */
class Rows {
  #root: string
  #id: string
  #file: string | null
  #at: number

  constructor(root: string, id: string) {
    this.#root = root
    this.#id = id
    this.#file = this.#find()
    this.#at = this.#file ? statSync(this.#file).size : 0
  }
  /** Claude names the folder after where it works, in a way of its own. */
  #find(): string | null {
    try {
      return readdirSync(this.#root).map((folder) => join(this.#root, folder, `${this.#id}.jsonl`)).find((file) => existsSync(file)) ?? null
    } catch { return null }
  }
  read(): Frame[] {
    this.#file ??= this.#find()
    if (!this.#file) return []
    let file: number | undefined
    try {
      file = openSync(this.#file, 'r')
      const data = Buffer.alloc(Math.max(0, fstatSync(file).size - this.#at))
      const length = readSync(file, data, 0, data.length, this.#at)
      // The last line may not be complete yet.
      const end = data.subarray(0, length).lastIndexOf('\n') + 1
      this.#at += end
      return data.toString('utf8', 0, end).split('\n').flatMap(rowOf)
    } catch (error) {
      console.error('What was said in a call could not be read:', (error as Error).message)
      return []
    } finally {
      if (file !== undefined) closeSync(file)
    }
  }
}
/** Most rows are about other things, and some are long. */
function rowOf(text: string): Frame[] {
  if (!/"type":"(user|assistant|system)"/.test(text)) return []
  try { return [JSON.parse(text)] } catch { return [] }
}
function lineOf({ subtype, content, uuid }: Frame): Line | null {
  const [, who, text] = (subtype === 'voice_call_talk' && /^(User|Claude) \(voice\): ([^]*)/m.exec(String(content))) || []
  return text?.trim() ? { key: `voice ${uuid}`, who: who === 'User' ? 'person' : 'claude', text: text.trim() } : null
}
