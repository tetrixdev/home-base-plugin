/**
 * Where the Claudes that home base starts, and the commands these run, can ask home base something:
 * a port on this machine only. Each Claude has a code of its own, in its surroundings, that ends
 * with it. Here what tools say is cleaned of keys. The keys themselves only leave through `run`,
 * and only those of which the person allowed that.
 */
import { randomBytes } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createPlain, type AddressInfo, type Server as Plain, type Socket } from 'node:net'
import { delimiter, dirname, join, resolve } from 'node:path'
import { homeOf, type Env, type Settings } from './claude.ts'
import { PROGRAMS } from './for-claude.ts'
import { Refusal } from './refusal.ts'
import { Cleaner } from './hiding.ts'
import { NAME, type Secrets } from './secrets.ts'
import { unsent } from './unsent.ts'

/** Shows the person that Claude needs a key, where that Claude can be seen. */
export type AskForKey = (name: string, about: string) => void
/** What a Claude is started with. */
export interface Pass {
  env: Record<string, string>
  settings: Settings
  /** That Claude has ended. */
  end(): void
}

export const MAX_HOOK = 64 * 1024 * 1024
const MAX_ASKED = 16 * 1024 * 1024
/** Milliseconds the end of what was said may be held back, because it could be the beginning of a key. */
const HOLD = 20
/** The same for what is the beginning of a key, sign for sign: a program can pause in the middle of one. Not for ever, because it can be an ordinary word. */
const HOLD_BEGINNING = 5000
/** So much of the mark can also be the end of ordinary words. */
const FEW = 8
/** Seconds. Without an answer in time it counts as failed. */
const HOOK_PATIENCE = 10
/** https://code.claude.com/docs/en/hooks */
const EVENTS = { PreToolUse: 'before', PostToolUse: 'after', PostToolBatch: 'batch', SubagentStop: 'report', UserPromptSubmit: 'prompt' }
/** With these Claude tells a helper something: a script and a skill can start helpers too. */
const TO_HELPERS = ['Agent', 'SendMessage', 'Skill', 'Workflow']
/** With these a helper hands over its report: on auto, and in a script that wants it in a fixed form. Any other report is its last words, for SubagentStop. */
const HANDS_OVER = ['SubagentHandback', 'StructuredOutput']
/** So often a helper hears that a key is in its report. Claude Code has such a limit too, but begins to count anew at each use of a tool. */
const MOST_AGAIN = 8

/** Of a Claude: how it can ask for a key, if there is a way, the folder of its settings, and the folder it began in, which it can leave. */
interface Whose { ask: AskForKey | null; config: string; began?: string }

/** Null when it cannot be looked through. */
async function readScript(path: string): Promise<string | null> {
  const found = await stat(path).catch(() => null)
  return found?.isFile() && found.size <= MAX_ASKED ? await readFile(path, 'utf8').catch(() => null) : null
}
/**
 * The files with scripts for helpers that this tool can start. All that are saved, and not only the one that is named:
 * the name stands inside the file, and a script can start others by their names.
 */
async function scriptsFor({ cwd, tool_name, tool_input }: any, { config, began }: Whose): Promise<string[]> {
  if (tool_name !== 'Workflow') return []
  const here = resolve(String(cwd ?? '/'))
  const folders = new Set([join(config, 'workflows')])
  for (const from of [here, began ?? here]) for (let at = from, last = ''; at !== last; last = at, at = dirname(at)) folders.add(join(at, '.claude', 'workflows'))
  const saved = await Promise.all([...folders].map(async (folder) => (await readdir(folder).catch(() => [])).filter((name) => name.endsWith('.js')).map((name) => join(folder, name))))
  return [...typeof tool_input?.scriptPath === 'string' ? [resolve(here, tool_input.scriptPath)] : [], ...saved.flat()]
}

export class Door {
  #server: Server
  #cleaner: Plain
  #cleaned = new Set<Socket>()
  /** How often each helper heard that a key is in its report. */
  #told = new Map<string, number>()
  /** The second connection of a command, by the first. */
  #seconds = new Map<string, PromiseWithResolvers<Socket>>()
  #secrets: Secrets
  /** Each Claude, by its code. */
  #codes = new Map<string, Whose>()

  private constructor(secrets: Secrets) {
    this.#secrets = secrets
    this.#server = createServer((req, res) => void this.#handle(req, res))
    this.#cleaner = createPlain({ allowHalfOpen: true, noDelay: true }, (socket) => {
      this.#cleaned.add(socket.on('close', () => this.#cleaned.delete(socket)))
      this.#clean(socket)
    })
  }
  static async open(secrets: Secrets): Promise<Door> {
    const door = new Door(secrets)
    await Promise.all([door.#server, door.#cleaner].map((server) => new Promise<void>((done, failed) => server.once('error', failed).listen(0, '127.0.0.1', done))))
    return door
  }
  get #at(): string {
    return `http://127.0.0.1:${portOf(this.#server)}`
  }
  async close(): Promise<void> {
    this.#codes.clear()
    const closed = [this.#server, this.#cleaner].map((server) => new Promise((done) => server.close(done)))
    this.#server.closeAllConnections()
    for (const socket of this.#cleaned) socket.destroy()
    await Promise.all(closed)
  }

  /** Is there one of the keys in it? */
  finds(text: string): boolean {
    return this.#secrets.hider.finds(text)
  }
  /** For what no hook saw, such as what goes to a Claude from before one of the keys was known. Every text in the value. */
  clean<T>(value: T): T {
    return this.#secrets.hider.cleanAll(value)
  }
  /** Of a whole file. hidden: the names of the keys that were in it. */
  cleanFile(given: Buffer): { bytes: Buffer; hidden: string[] } {
    const { ready } = this.#secrets.hider.clean(given)
    return { bytes: ready, hidden: ready.equals(given) ? [] : this.#secrets.list().map(({ name }) => name).filter((name) => ready.includes(`[hidden: ${name}]`)) }
  }
  /** For when a key was asked for. */
  whenSaved(tell: (name: string) => void): void {
    this.#secrets.saved.add(tell)
  }
  pass(env: Env, ask: AskForKey | null = null): Pass {
    const code = randomBytes(32).toString('base64url')
    this.#codes.set(code, { ask, config: env.CLAUDE_CONFIG_DIR || join(homeOf(env), '.claude') })
    const ours = { CLAUDE_CODE_SHELL_PREFIX: join(PROGRAMS, 'around'), CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1' }
    const hook = (what: string) => [{ ...(what === 'before' && { matcher: ['Write', 'Edit', 'NotebookEdit', ...TO_HELPERS, ...HANDS_OVER].join('|') }), hooks: [{ type: 'http', url: `${this.#at}/hook/${what}`, timeout: HOOK_PATIENCE, onFailure: 'block', headers: { Authorization: 'Bearer $HOME_BASE_KEYS_CODE' }, allowedEnvVars: ['HOME_BASE_KEYS_CODE'] }] }]
    return {
      env: { ...ours, HOME_BASE_KEYS: this.#at, HOME_BASE_KEYS_CODE: code, HOME_BASE_KEYS_CLEAN: String(portOf(this.#cleaner)), HOME_BASE_NODE: process.execPath, PATH: [PROGRAMS, env.PATH].filter(Boolean).join(delimiter) },
      // Also as settings, because those of the person win from what is in the surroundings.
      settings: { env: ours, hooks: Object.fromEntries(Object.entries(EVENTS).map(([event, what]) => [event, hook(what)])) },
      end: () => { this.#codes.delete(code) },
    }
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      // A web page cannot know a code, and has nothing to look for here.
      const code = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
      const whose = this.#codes.get(code)
      if (!whose || req.headers.origin !== undefined || req.method !== 'POST') throw new Refusal(403, 'Not possible.')
      const [, path = '', event = ''] = (req.url ?? '').split('/')
      const asked = await readJson(req, path === 'hook' || path === 'where' ? MAX_HOOK : MAX_ASKED)
      if (path === 'hook') return answer(res, await this.#hook(event, asked, whose))
      if (path === 'list') return answer(res, { keys: this.#secrets.list().map(({ name, about, to, writes, runs, variable }) => ({ name, about, to, writes, runs, variable })) })
      if (path === 'ask') return answer(res, { words: this.#ask(asked, whose.ask) })
      if (path === 'where') return answer(res, { found: this.#secrets.hider.where(asked) })
      if (path === 'run') return answer(res, { env: this.#run(asked) })
      if (path === 'request') return await this.#request(asked, res)
      throw new Refusal(404, 'Not possible.')
    } catch (error) {
      if (res.headersSent) return void res.destroy()
      if (!(error instanceof Refusal)) console.error('Something Claude asked for failed:', this.#secrets.hider.cleanText((error as Error).message))
      res.statusCode = error instanceof Refusal ? error.status : 500
      answer(res, { error: error instanceof Refusal ? error.message : 'Something went wrong in home base.' })
    }
  }

  /**
   * For bin/around: text in, clean text out. The first line says whose it is and with which mark a command ends.
   * What was said before the mark goes back over the same connection, which then ends. What comes after it is from
   * programs that the command left behind; that goes over a second connection, after one sign that the first is done.
   */
  #clean(socket: Socket): void {
    let rest: Buffer = Buffer.alloc(0)
    socket.on('error', () => socket.destroy())
    const first = (data: Buffer) => {
      rest = Buffer.concat([rest, data])
      const end = rest.indexOf('\n')
      if (end < 0) return rest.length > 1000 && socket.destroy()
      const [code = '', which, mark = ''] = rest.subarray(0, end).toString().split(' ')
      if (!this.#codes.has(code) || !mark) return socket.destroy()
      const [key, after] = [`${code} ${mark}`, rest.subarray(end + 1)]
      if (which === 'rest') { this.#second(key).resolve(socket); return }
      socket.off('data', first)
      this.#pass(socket, after, Buffer.from(mark), key)
    }
    socket.on('data', first)
  }
  #second(key: string): PromiseWithResolvers<Socket> {
    let second = this.#seconds.get(key)
    if (!second) this.#seconds.set(key, second = Promise.withResolvers())
    return second
  }
  #pass(socket: Socket, first: Buffer, mark: Buffer, key: string): void {
    const cleaner = new Cleaner(() => this.#secrets.hider)
    let to = socket
    /** Could be the beginning of the mark. */
    let half: Buffer = Buffer.alloc(0)
    /** How much of that went on to the cleaner all the same. */
    let given = 0
    let timer: NodeJS.Timeout | undefined
    let turn: NodeJS.Immediate | undefined
    const show = (text: Buffer) => {
      if (text.length && !to.destroyed && !to.write(text)) { socket.pause(); to.once('drain', () => socket.resume()).once('close', () => socket.resume()) }
    }
    const showMost = () => {
      // More than a few signs of the mark are no accident.
      if (half.length < FEW) { show(cleaner.add(half.subarray(given))); given = half.length }
      show(cleaner.most())
      if (cleaner.waits) timer = setTimeout(() => show(cleaner.flush()), HOLD_BEGINNING)
    }
    const rest = () => { clearTimeout(timer); clearImmediate(turn) }
    const hear = async (data: Buffer): Promise<void> => {
      rest()
      const text = half.length ? Buffer.concat([half, data]) : data
      const at = text.indexOf(mark)
      const end = at < 0 ? text.length - beginOf(mark, text) : at
      show(cleaner.add(text.subarray(given, Math.max(given, end))))
      if (at >= 0) {
        show(cleaner.flush())
        half = Buffer.alloc(0)
        given = 0
        if (to !== socket) return void to.end()
        socket.pause()
        to = await this.#second(key).promise
        to.write('+')
        socket.end()
        socket.resume()
        const after = text.subarray(at + mark.length)
        return after.length ? hear(after) : undefined
      }
      half = text.subarray(end)
      given = Math.max(0, given - end)
      // When we were busy ourselves, more may be here already: that is heard first, and then this does not come.
      if (half.length > given || cleaner.waits) timer = setTimeout(() => { turn = setImmediate(showMost) }, HOLD)
    }
    socket.on('data', hear)
    socket.on('close', () => {
      rest()
      show(cleaner.add(half.subarray(given)))
      show(cleaner.flush())
      const second = this.#second(key)
      this.#seconds.delete(key)
      void second.promise.then((other) => other.end())
    })
    void hear(first)
  }

  /** What a helper hears that has a key in its report, so that it reports again. Null: it can go. */
  #again(helper: unknown, report: unknown): string | null {
    const { hider } = this.#secrets
    const id = String(helper)
    const times = (this.#told.get(id) ?? 0) + 1
    this.#told.delete(id)
    if (!hider.findsIn(report) || times > MOST_AGAIN) return null
    this.#told.set(id, times)
    const names = [...new Set(JSON.stringify(hider.cleanAll(report)).match(/(?<=\[hidden: )[^\]]+(?=\])/g))].join(', ')
    return `Your report was not handed over: a key of the person is in it (${names}). Give the whole report again, with only the name of the key in its place.`
  }
  async #hook(event: string, input: any, whose: Whose): Promise<object> {
    // The first thing we hear is a message of the person, before Claude can go anywhere.
    if (typeof input.cwd === 'string') whose.began ??= resolve(input.cwd)
    const { hider } = this.#secrets
    if (hider.none) return {}
    if (event === 'before') {
      // Only refuses. What may be done without asking stays up to the person's own rules.
      const refuse = (why: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } })
      // What a helper is told reaches it without the hook for prompts, which is only for the lead.
      if (TO_HELPERS.includes(input.tool_name)) {
        if (hider.findsIn(input.tool_input)) return refuse('Not sent: one of the keys of the person is in it. Leave it out and give its name instead: every helper can use a key by its name, see "secrets list".')
        for (const path of await scriptsFor(input, whose)) {
          const script = await readScript(path)
          if (script === null) return refuse(`Not started: home base could not read this script, to look for keys in it: ${hider.cleanText(path)}. Give the full path of an ordinary file, or take this one away if it is a saved script.`)
          if (hider.finds(script)) return refuse(`Not started: one of the keys of the person is in the script ${hider.cleanText(path)}. While it is there, no script for helpers starts. Take it out and give its name instead: every helper can use a key by its name, see "secrets list".`)
        }
        return {}
      }
      if (HANDS_OVER.includes(input.tool_name)) {
        const why = this.#again(input.agent_id, input.tool_input)
        return why ? refuse(why) : {}
      }
      const { content, new_string, new_source } = input.tool_input ?? {}
      const text = [content, new_string, new_source].filter((each) => typeof each === 'string').join('\n')
      const name = this.#secrets.list().find((each) => text.includes(`[hidden: ${each.name}]`))?.name
      return name === undefined ? {} : refuse(`[hidden: ${name}] is not what is in the file: home base took a key out there. Written back, it would destroy that key. Change only the lines around it, with Edit.`)
    }
    if (event === 'report') {
      const reason = this.#again(input.agent_id, input.last_assistant_message)
      return reason ? { decision: 'block', reason } : {}
    }
    if (event === 'after') {
      const clean = hider.cleanAll(input.tool_response)
      return JSON.stringify(clean) === JSON.stringify(input.tool_response) ? {} : { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: clean } }
    }
    if (event === 'batch') return (input.tool_calls ?? []).some(({ tool_response: said }: any) => hider.findsIn(said))
      ? { decision: 'block', reason: 'Home base stopped here: a tool answered with one of your keys in it, and it could not be taken out. Claude has not read it. Begin a new conversation to go on.' } : {}
    if (event === 'prompt') {
      const stop = (reason: string) => ({ decision: 'block', reason, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } })
      const prompt = String(input.prompt ?? '')
      // Not from a person: Claude Code passes on in these two ways what a helper says at its end, the second on auto.
      if (/^\s*<(task-notification|agent-message)[\s>]/.test(prompt) && hider.finds(prompt)) return stop('Held back: one of your keys is in the report of a helper. Claude has not read that report.')
      if (hider.finds(prompt)) return stop('Not sent: one of your keys is in it. Take it out; Claude can use the key by its name.')
      if ((await unsent(String(input.transcript_path ?? ''))).some((said) => hider.findsIn(said))) return stop('Not sent: the answer of a tool with one of your keys in it would go along. Begin a new conversation.')
      return {}
    }
    throw new Refusal(404, 'Not possible.')
  }

  #ask({ name, about }: any, ask: AskForKey | null): string {
    if (typeof name !== 'string' || !NAME.test(name)) throw new Refusal(400, 'Give the key a short name of small letters, digits and -, such as hetzner.')
    if (this.#secrets.find(name)) return `The key ${name} is there already: see "secrets list" for what it may do. The person can change that on the page Keys of home base.`
    if (!ask) return `Tell the person that you need the key ${name}, and that they can add it on the page Keys of home base: the small person at the top right, then Keys.`
    ask(name, this.#secrets.hider.cleanText(String(about ?? '')).slice(0, 200))
    return `The person now sees a card that asks for the key ${name}. Finish your answer without it. When it is saved, you get a message.`
  }
  #run({ names, what }: any): Record<string, string> {
    if (!Array.isArray(names) || !names.length) throw new Refusal(400, 'Say which key: --with <name>')
    const found = [...new Set(names.map(String))].map((name) => ({ name, ...this.#secrets.forCommand(name, String(what)) }))
    for (const { name, variable } of found) {
      const other = found.find((each) => each.variable === variable && each.name !== name)
      if (other) throw new Refusal(409, `The keys ${name} and ${other.name} both go in $${variable}. Use one at a time, or the person can change the variable on the page Keys of home base.`)
    }
    return Object.fromEntries(found.map(({ variable, value }) => [variable, value]))
  }
  async #request({ name, method, url, headers, body }: any, res: ServerResponse): Promise<void> {
    const { hider } = this.#secrets
    const { got, said } = await this.#secrets.request(String(name), { method: String(method).toUpperCase(), url: String(url), headers: headers ?? {}, ...(body !== undefined && { body: Buffer.from(String(body), 'base64') }) })
      .catch((error) => { throw error instanceof Refusal ? error : new Refusal(502, `No good answer from there: ${hider.cleanText(String(error.cause?.message ?? error.message))}`) })
    const about = hider.cleanAll({ status: got.status, words: got.statusText, to: got.headers.get('location') })
    res.writeHead(200, { 'x-about': Buffer.from(JSON.stringify(about)).toString('base64url') }).end(hider.clean(said).ready)
  }
}

const portOf = (server: Plain) => (server.address() as AddressInfo).port
const answer = (res: ServerResponse, value: object) => void res.setHeader('content-type', 'application/json').end(JSON.stringify(value))
/** How much of the end of this text could be the beginning of the mark. */
function beginOf(mark: Buffer, text: Buffer): number {
  for (let size = Math.min(mark.length - 1, text.length); size > 0; size--) if (text.subarray(text.length - size).equals(mark.subarray(0, size))) return size
  return 0
}
async function readJson(req: IncomingMessage, most: number): Promise<any> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > most) throw new Refusal(413, 'Too much data.')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()) ?? {} } catch { throw new Refusal(400, 'Not possible.') }
}
