/**
 * What Claude Code tells and asks home base during a call, through hooks for that one process:
 * https://code.claude.com/docs/en/hooks. Nothing is written in the person's settings.
 */
import { randomUUID } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Frame } from './claude-stream.ts'

/** Seconds that a question may wait for the person. */
const PATIENCE = 24 * 60 * 60
/** One question. A file that Claude wants to write is in it. */
const MAX_INPUT = 16 * 1024 * 1024

export interface HooksHear {
  asks(id: string, input: Frame): void
  /** Claude does not wait for the answer any more. */
  gone(id: string): void
  /** Claude is done with a turn, and says what still runs or is planned. */
  rests(input: Frame): void
}

export class CallHooks {
  #hears: HooksHear
  #open = new Map<string, Socket>()
  #path: string
  #server = createServer({ allowHalfOpen: true }, (socket) => this.#comes(socket))

  /** folder: private to this account, and with a short name. */
  constructor(folder: string, hears: HooksHear) {
    this.#path = join(folder, 'asks')
    this.#hears = hears
  }
  async open(): Promise<void> {
    await new Promise<void>((done, fail) => { this.#server.once('error', fail).listen(this.#path, done) })
    this.#server.on('error', (error) => console.error('The questions of a call do not come through:', error.message))
  }
  /** For Claude Code's settings. */
  get settings(): object {
    const hook = { type: 'command', command: process.execPath, args: [fileURLToPath(new URL('./call-hook.ts', import.meta.url)), this.#path] }
    return { PermissionRequest: [{ hooks: [{ ...hook, timeout: PATIENCE }] }], Stop: [{ hooks: [{ ...hook, timeout: 10 }] }] }
  }
  #comes(socket: Socket): void {
    const id = randomUUID()
    let text = ''
    socket.setEncoding('utf8')
    socket.on('error', () => socket.destroy())
    socket.on('data', (data: string) => {
      if ((text += data).length > MAX_INPUT) socket.destroy()
    })
    socket.on('close', () => { if (this.#open.delete(id)) this.#hears.gone(id) })
    socket.on('end', () => {
      let input: Frame
      try { input = JSON.parse(text) } catch { return void socket.destroy() }
      if (input?.hook_event_name !== 'PermissionRequest') {
        // Not held up: what we would answer changes nothing.
        socket.end()
        if (input?.hook_event_name === 'Stop') this.#hears.rests(input)
        return
      }
      this.#open.set(id, socket)
      this.#hears.asks(id, input)
    })
  }
  answer(id: string, decision: object): void {
    const socket = this.#open.get(id)
    this.#open.delete(id)
    socket?.end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }))
  }
  /** All that is open, with the same answer. */
  answerAll(decision: object): void {
    for (const id of [...this.#open.keys()]) this.answer(id, decision)
  }
  close(): void {
    this.#server.close()
    for (const socket of this.#open.values()) socket.destroy()
    this.#open.clear()
  }
}
