/**
 * A tool server (MCP) of the person, started once more by us, so that a card can use its tools.
 * Claude does not pass on such calls. Only those that Claude has connected are started, with the
 * same command, so nothing runs here that did not run already. A card can do no more with it than
 * the server's own maker could: it is their program and their card.
 */
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

const PATIENCE = 60_000
const MAX_LINE = 8 * 1024 * 1024
/** Ended after this long without a call. */
const REST = 5 * 60_000

export interface Command { command: string; args: string[] }
type Waiting = { done: (result: unknown) => void; failed: (error: Error) => void; timer: NodeJS.Timeout }

export class ToolServer {
  /** It has ended, so for a next call there has to be another. */
  over = false
  #child
  #last = 0
  #waiting = new Map<number, Waiting>()
  #ready: Promise<unknown>
  #rest: NodeJS.Timeout | undefined

  constructor({ command, args }: Command, env: Record<string, string>, folder: string, umask: number) {
    const ours = process.umask(umask)
    try {
      this.#child = spawn(command, args, { cwd: folder, env, stdio: ['pipe', 'pipe', 'ignore'] })
    } finally {
      process.umask(ours)
    }
    const decoder = new StringDecoder('utf8')
    let rest = ''
    this.#child.stdout.on('data', (data: Buffer) => {
      const lines = (rest + decoder.write(data)).split('\n')
      rest = lines.pop()!
      for (const line of lines) this.#heard(line)
      if (rest.length > MAX_LINE) this.end()
    })
    this.#child.stdin.on('error', () => { /* told below */ })
    this.#child.on('error', () => this.#ended())
    this.#child.on('close', () => this.#ended())
    this.#ready = this.#ask('initialize', { protocolVersion: '2025-11-25', capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }, clientInfo: { name: 'home-base', version: '1' } })
      .then(() => { this.#tell({ method: 'notifications/initialized' }) })
    this.#ready.catch(() => { /* each call tells it */ })
  }
  async call(name: string, given: unknown): Promise<unknown> {
    clearTimeout(this.#rest)
    this.#rest = setTimeout(() => this.end(), REST)
    await this.#ready
    return this.#ask('tools/call', { name, arguments: given })
  }
  end(): void {
    this.#child.kill()
    this.#ended()
  }

  #tell(message: object): void {
    if (this.#child.stdin.writable) this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }
  #ask(method: string, params: object): Promise<unknown> {
    if (this.over) return Promise.reject(new Error('The tool has stopped.'))
    const id = ++this.#last
    return new Promise((done, failed) => {
      const timer = setTimeout(() => { this.#waiting.delete(id); failed(new Error('The tool does not answer.')) }, PATIENCE)
      this.#waiting.set(id, { done, failed, timer })
      this.#tell({ id, method, params })
    })
  }
  #heard(line: string): void {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (!message || typeof message !== 'object') return
    // Something it wants of us.
    if (message.method) return message.id === undefined ? undefined : this.#tell({ id: message.id, ...(message.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Not possible here' } }) })
    const waiting = this.#waiting.get(message.id)
    if (!waiting) return
    this.#waiting.delete(message.id)
    clearTimeout(waiting.timer)
    if (message.error) waiting.failed(new Error(String(message.error.message ?? 'That did not work.')))
    else waiting.done(message.result)
  }
  #ended(): void {
    this.over = true
    clearTimeout(this.#rest)
    for (const { failed, timer } of this.#waiting.values()) { clearTimeout(timer); failed(new Error('The tool has stopped.')) }
    this.#waiting.clear()
  }
}
