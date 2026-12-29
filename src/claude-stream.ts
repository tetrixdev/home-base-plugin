/**
 * The unmodified `claude`, spoken to in JSON lines instead of through a terminal. One process for
 * one conversation, kept open between messages. `--permission-prompt-tool stdio` makes Claude
 * bring its questions to us; that value is not in its documentation, so tests/real-claude.test.ts
 * tries it with the version installed here. https://code.claude.com/docs/en/headless
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { Settings } from './claude.ts'
import { answerOf, OURS, type OurTool } from './our-tools.ts'
import type { Role } from './team.ts'

export type Frame = Record<string, any>
/** Something Claude may do, as it suggests it itself: a tool, and perhaps with what. */
export interface Rule { toolName: string; ruleContent?: string }
/** As it is written in Claude's settings. */
const written = ({ toolName, ruleContent }: Rule) => ruleContent ? `${toolName}(${ruleContent.replace(/[\\()]/g, '\\$&')})` : toolName
export interface Start {
  file: string
  folder: string
  env: Record<string, string>
  /** For the files Claude makes. Ours is stricter, and would be passed on otherwise. */
  umask: number
  /** Claude's own name for the conversation to go on with. */
  goOn: string | null
  /** A folder it may read in without asking, besides its own. */
  reads: string
  /** A folder it never reads in, whatever else it may. */
  never: string
  /** Added after Claude's own instructions, which stay, like those of the person. */
  told: string
  settings?: Settings
  /** Tools of home base itself. They need no yes. */
  tools?: OurTool[]
  /** Kinds of helpers that Claude can start here, besides its own. */
  roles?: Record<string, Role>
  /** Folders of home base it may read in without asking, and change nothing in, whatever else it may. */
  looksUp?: string[]
}
/** What a Claude in a conversation gets, also in a call. env: beside what every Claude has. */
export type InChat = Pick<Start, 'env' | 'settings' | 'reads' | 'looksUp' | 'never' | 'told' | 'roles'>
/** default: asks first. auto: Claude Code itself judges each step, and holds back what looks dangerous. */
export type Mode = 'default' | 'auto'
export interface Talking {
  /** Words, or parts as in the Messages API. While Claude is at work it reads them between two steps, and says so with their id. */
  say(content: string | object[], id: string): void
  answer(requestId: string, response: object): void
  /**
   * What Claude is doing now ends, its helpers too; the conversation does not, nor a command that it started itself in
   * the background. What was said and not read yet is dropped: `cancelled` tells which.
   */
  interrupt(): Promise<Frame | null>
  /** Takes back what was said and not read yet. False: too late. */
  unsay(id: string): Promise<boolean>
  /** When it asks. Counts at once, also for its helpers. Empty: done; otherwise why not. Null: it ended before. */
  mode(mode: Mode): Promise<string | null>
  /** Ends one helper or command that runs in it. */
  endTask(id: string): void
  /** What it says of itself once it has started, such as which models there are. Null: it ended before. */
  started: Promise<Frame | null>
  /** What it may do without asking, instead of what was said here before. Counts at once. False: it did not take it. */
  allow(rules: Rule[]): Promise<boolean>
  /** Something to ask of Claude Code itself. Null: it cannot, or it ended. */
  ask(request: Frame): Promise<Frame | null>
  /** Ends the process, by force if it takes too long. */
  stop(): void
}

/** Without a flag about permissions: until something is chosen in a conversation, whether Claude asks first is the person's own setting in Claude. */
const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--replay-user-messages', '--permission-prompt-tool', 'stdio']
const PATIENCE = 3000
/** One line of its output. More is not a conversation any more. */
const MAX_LINE = 64 * 1024 * 1024
/** Much more than is shown, so that a key is whole when it is looked for, however it is written: one has at most 20,000 signs. */
const LAST_WORDS = 200_000

/** For a rule: everything in a folder. A sign that could mean something in a rule is a ? there, which stands for any one. */
const within = (tool: string, folder: string) => `${tool}(/${folder.replace(/[^\w/.-]/g, '?')}/**)`

/**
 * What a Claude of home base gets on top of the person's own settings and rules, which hold as well: in the
 * chat, and in a call. A version that does not know one of the settings leaves it.
 */
export const asInChat = ({ reads, looksUp = [], never, told, settings }: Omit<InChat, 'env' | 'roles'>) => ({
  settings: {
    ...settings, showThinkingSummaries: true,
    // Only to read. With --add-dir it would be a folder of its own, where auto writes without any check.
    permissions: { deny: [within('Read', never), ...looksUp.map((folder) => within('Edit', folder))], allow: [within('Read', reads), ...looksUp.map((folder) => within('Read', folder))] },
  },
  args: ['--append-system-prompt', told],
})

export function talk({ file, folder, env, umask, goOn, tools = [], roles, ...inChat }: Start, heard: (frame: Frame) => void, ended: (lastWords: string) => void): Talking {
  const ours = process.umask(umask)
  const { settings, args } = asInChat(inChat)
  const permissions = { ...settings.permissions, allow: [...settings.permissions.allow, ...tools.map(({ name }) => `mcp__${OURS}__${name}`)] }
  let child
  try {
    // A group of its own: Ctrl+C for home base must not reach it, and what it started can be ended with it.
    child = spawn(file, [...ARGS, ...args, '--settings', JSON.stringify({ ...settings, permissions }), ...(goOn ? ['--resume', goOn] : [])], { cwd: folder, env: { ...env, PWD: folder }, detached: true, stdio: 'pipe' })
  } finally {
    process.umask(ours)
  }
  const claude = child
  const decoder = new StringDecoder('utf8')
  let line: string[] = []
  let length = 0
  let lastWords = ''
  let open = true
  let stopping = false
  const timers: NodeJS.Timeout[] = []
  const asked = new Map<string, (response: Frame | null) => void>()
  const kill = (signal: NodeJS.Signals) => { try { if (claude.pid) process.kill(-claude.pid, signal) } catch { /* gone already */ } }
  const tell = (frame: Frame) => { if (open && claude.stdin.writable) claude.stdin.write(`${JSON.stringify(frame)}\n`) }
  const hear = (text: string) => {
    if (!text.trim()) return
    let frame: Frame
    try { frame = JSON.parse(text) } catch { return }
    if (!frame || typeof frame !== 'object') return
    const waiting = frame.type === 'control_response' && asked.get(frame.response?.request_id)
    if (waiting) {
      asked.delete(frame.response.request_id)
      return waiting(frame.response)
    }
    // Only told, never held up: what we would answer changes nothing.
    if (frame.type === 'control_request' && frame.request?.subtype === 'hook_callback') {
      tell({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } })
      return heard(frame)
    }
    if (frame.type === 'control_request' && frame.request?.subtype === 'mcp_message' && frame.request.server_name === OURS)
      // One that wants no answer gets an empty one, because Claude Code waits for something.
      return void answerOf(tools, frame.request.message).then((mcp_response) => tell({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: { mcp_response: mcp_response ?? { jsonrpc: '2.0', result: {}, id: 0 } } } }))
    // Something we do not know: say so, or Claude waits for ever.
    if (frame.type === 'control_request' && frame.request?.subtype !== 'can_use_tool')
      return tell({ type: 'control_response', response: { subtype: 'error', request_id: frame.request_id, error: 'Not possible here.' } })
    heard(frame)
  }
  claude.stdout.on('data', (data: Buffer) => {
    const parts = decoder.write(data).split('\n')
    for (const [i, part] of parts.entries()) {
      line.push(part)
      length += part.length
      if (i < parts.length - 1) {
        const whole = line.join('')
        line = []
        length = 0
        hear(whole)
      }
    }
    if (length > MAX_LINE) kill('SIGKILL')
  })
  claude.stderr.on('data', (data: Buffer) => { lastWords = (lastWords + data).slice(-LAST_WORDS) })
  claude.stdin.on('error', () => { /* it has ended, which is told below */ })
  const end = () => {
    if (!open) return
    open = false
    timers.forEach(clearTimeout)
    // What it started and left behind.
    kill('SIGKILL')
    for (const answer of asked.values()) answer(null)
    ended(lastWords.trim())
  }
  claude.on('error', (error) => { lastWords = error.message; end() })
  claude.on('exit', () => {
    // Usually everything it said has been read right after this. A program it left behind can keep the line open.
    timers.push(setTimeout(end, 500))
  })
  claude.on('close', end)
  const request = (request: Frame) => new Promise<Frame | null>((answer) => {
    if (!open) return answer(null)
    const request_id = randomUUID()
    asked.set(request_id, answer)
    tell({ type: 'control_request', request_id, request })
  })
  const ask = async (what: Frame) => {
    const response = await request(what)
    return response?.subtype === 'success' ? response.response ?? {} : null
  }
  const interrupt = () => ask({ subtype: 'interrupt', cancel_queued: true })
  // At the end of each turn it then tells what it has planned, which is told in no other way.
  const started = ask({ subtype: 'initialize', hooks: { Stop: [{ hookCallbackIds: ['stop'] }] }, ...(tools.length && { sdkMcpServers: [OURS] }), ...(roles && { agents: roles }) })
  return {
    started,
    say: (content, uuid) => tell({ type: 'user', uuid, message: { role: 'user', content } }),
    answer: (request_id, response) => tell({ type: 'control_response', response: { subtype: 'success', request_id, response } }),
    interrupt,
    unsay: async (message_uuid) => (await ask({ subtype: 'cancel_async_message', message_uuid }))?.cancelled === true,
    mode: async (mode) => {
      const response = await request({ subtype: 'set_permission_mode', mode })
      return response && (response.subtype === 'success' ? '' : String(response.error || 'no reason given').replace(/^Cannot set permission mode to \w+: /, ''))
    },
    endTask: (task_id) => tell({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'stop_task', task_id } }),
    // As a setting of this process, because what is given along with an answer cannot be taken back. The whole list each time, so ours again too.
    allow: async (rules) => await ask({ subtype: 'apply_flag_settings', settings: { permissions: { ...permissions, allow: [...permissions.allow, ...rules.map(written)] } } }) !== null,
    ask,
    stop() {
      if (stopping) return
      stopping = true
      // First neatly: ended by a signal, Claude would go on with the cut-off work next time.
      void interrupt()
      claude.stdin.end()
      timers.push(setTimeout(() => kill('SIGTERM'), PATIENCE), setTimeout(() => kill('SIGKILL'), PATIENCE + 2000))
    },
  }
}
