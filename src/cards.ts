/**
 * Small pages that tools bring along (MCP Apps, https://modelcontextprotocol.io/extensions/apps):
 * which tool has one, and the calls that such a page makes to the tools of its own server. What
 * Claude tells about a server can hold keys, so of that only names and states leave this file.
 */
import { createHash } from 'node:crypto'
import { claudeEnv } from './claude.ts'
import type { Frame } from './claude-stream.ts'
import type { Surroundings } from './terminal.ts'
import { OURS } from './our-tools.ts'
import { ToolServer, type Command } from './tool-server.ts'

export const CARD_TYPE = 'text/html;profile=mcp-app'
/** Calls of all cards of one person together. */
const PER_MINUTE = 120
const AT_ONCE = 8

interface Tool { name: string; uri: string | null; forCards: boolean; reads: boolean }
interface Server { name: string; state: string; command: Command | null; tools: Tool[]; is: string }
/** Which servers a person lets show cards: by name, and by what it is, because anyone can take a name. */
export interface Allowed { get(name: string): string | null; set(name: string, is: string | null): void }
/** As Claude Code makes the name it calls a tool by. */
const plain = (name: string) => name.replace(/[^\w-]/g, '_')

export class Cards {
  #surroundings: Surroundings
  /** Per conversation, what Claude told last: the servers differ per folder. */
  #known = new Map<string, Server[]>()
  #running = new Map<string, ToolServer>()
  #lately: number[] = []
  #busy = 0

  constructor(surroundings: Surroundings) {
    this.#surroundings = surroundings
  }
  /** The answer to `mcp_status`. */
  learn(conversation: string, folder: string, status: Frame | null): void {
    if (!Array.isArray(status?.mcpServers)) return
    this.#known.set(conversation, status.mcpServers.filter(({ name }: Frame) => name !== OURS).map(({ name, status: state, config, scope, tools }: Frame) => ({
      name: String(name), state: String(state),
      command: config?.type === 'stdio' && typeof config.command === 'string' ? { command: config.command, args: (config.args ?? []).map(String) } : null,
      is: createHash('sha256').update(JSON.stringify([config?.type, config?.command, config?.args, config?.url,
        // One that is not the person's own for everywhere belongs to its project, where the same words can start something else.
        scope !== 'user' && folder])).digest('hex'),
      tools: (Array.isArray(tools) ? tools : []).map(({ name, _meta, annotations }: Frame) => {
        const uri = _meta?.ui?.resourceUri ?? _meta?.['ui/resourceUri']
        const seen = _meta?.ui?.visibility
        return { name: String(name), uri: typeof uri === 'string' && uri.startsWith('ui://') ? uri : null, forCards: !Array.isArray(seen) || seen.includes('app'), reads: (annotations?.readOnly ?? annotations?.readOnlyHint) === true }
      }),
    })))
  }
  forget(conversation: string): void {
    this.#known.delete(conversation)
  }
  /** Null: Claude has not told yet. cards: whether it may show its own, if it has any. */
  servers(conversation: string, allowed: Allowed): { name: string; state: string; tools: number; cards?: boolean }[] | null {
    return this.#known.get(conversation)?.map(({ name, state, tools, is }) => ({ name, state, tools: tools.length,
      ...(tools.some(({ uri }) => uri) && { cards: allowed.get(name) === is }) })) ?? null
  }
  allow(conversation: string, name: unknown, may: boolean, allowed: Allowed): void {
    const server = this.#known.get(conversation)?.find((one) => one.name === name)
    if (server) allowed.set(server.name, may ? server.is : null)
  }
  /** Whether it may still be shown and used. A server that is not known now is judged by its name; its tools cannot be used then. */
  may(conversation: string, name: string, allowed: Allowed): boolean {
    const is = allowed.get(name)
    const server = this.#known.get(conversation)?.find((one) => one.name === name)
    return is !== null && (!server || server.is === is)
  }
  /** What a card may use without a press: tools for cards that say they change nothing. */
  reads(conversation: string, name: string): string[] {
    return this.#known.get(conversation)?.find((one) => one.name === name)?.tools.filter(({ reads, forCards }) => reads && forCards).map((tool) => tool.name) ?? []
  }
  /** Where the page of a tool is, by the name Claude calls it. */
  of(conversation: string, name: string): { server: string; tool: string; uri: string } | null {
    for (const server of this.#known.get(conversation) ?? [])
      for (const { name: tool, uri } of server.tools)
        if (uri && name === `mcp__${plain(server.name)}__${plain(tool)}`) return { server: server.name, tool, uri }
    return null
  }
  /** A card uses a tool of its own server, and never of another. */
  async call(conversation: string, folder: string, name: string, tool: string, given: unknown): Promise<unknown> {
    const server = this.#known.get(conversation)?.find((one) => one.name === name)
    if (!server) throw new Error('This card is from earlier. Ask Claude to show it again, to use its buttons.')
    if (server.state !== 'connected') throw new Error(`${name} is not connected.`)
    if (!server.tools.some((one) => one.name === tool && one.forCards)) throw new Error('This card may not use that tool.')
    if (!server.command) throw new Error(`The buttons of ${name} do not work here, because it does not run on this machine. Ask Claude instead.`)
    const now = Date.now()
    this.#lately = this.#lately.filter((time) => time > now - 60_000)
    if (this.#lately.length >= PER_MINUTE || this.#busy >= AT_ONCE) throw new Error('Too many calls. Please wait a moment.')
    this.#lately.push(now)
    this.#busy++
    try {
      const key = JSON.stringify([server.command, folder])
      let running = this.#running.get(key)
      if (!running || running.over) {
        const { env, umask } = this.#surroundings
        for (const [old, each] of this.#running) if (each.over) this.#running.delete(old)
        this.#running.set(key, running = new ToolServer(server.command, { ...claudeEnv(env), PWD: folder }, folder, umask))
      }
      return await running.call(tool, given)
    } finally {
      this.#busy--
    }
  }
  close(): void {
    for (const one of this.#running.values()) one.end()
  }
}
