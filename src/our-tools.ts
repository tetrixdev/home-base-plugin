/**
 * Tools that home base itself gives to Claude. Claude Code reaches them over the line it already
 * has with us (an "SDK server" of the Model Context Protocol), so there is no port, no login and no
 * other process. What they do is up to who makes them.
 */
import type { Frame } from './claude-stream.ts'

/** As Claude Code names it: a tool is then mcp__home_base__<name>. */
export const OURS = 'home_base'
export interface OurTool {
  name: string
  about: string
  /** What it takes, all of it text. */
  takes?: Record<string, { about: string; optional?: true }>
  /** An error that is thrown goes to Claude in its words. */
  run(given: Record<string, string>): string | Promise<string>
}
const VERSION = '2025-11-25'
/** The most of one value. */
const MAX = 10_000

const described = ({ name, about, takes = {} }: OurTool) => ({
  name, description: about,
  inputSchema: {
    type: 'object', properties: Object.fromEntries(Object.entries(takes).map(([key, { about }]) => [key, { type: 'string', description: about }])),
    required: Object.keys(takes).filter((key) => !takes[key]!.optional), additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  // Or a helper first has to find out that it is there.
  _meta: { 'anthropic/alwaysLoad': true },
})

/** What to answer to one message. Null: it wants no answer. */
export async function answerOf(tools: OurTool[], message: Frame): Promise<Frame | null> {
  const { id, method, params } = message ?? {}
  if (id === undefined) return null
  const result = (result: object) => ({ jsonrpc: '2.0', id, result })
  if (method === 'initialize') return result({ protocolVersion: params?.protocolVersion ?? VERSION, capabilities: { tools: {} }, serverInfo: { name: OURS, version: '1' } })
  if (method === 'ping') return result({})
  if (method === 'tools/list') return result({ tools: tools.map(described) })
  const tool = method === 'tools/call' && tools.find(({ name }) => name === params?.name)
  if (!tool) return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Not possible here' } }
  try {
    const given: Record<string, string> = {}
    for (const [key, { optional }] of Object.entries(tool.takes ?? {})) {
      const value = params.arguments?.[key]
      if (value === undefined && optional) continue
      if (typeof value !== 'string' || !value.trim() || value.length > MAX) throw new Error(`"${key}" has to be a text.`)
      given[key] = value
    }
    return result({ content: [{ type: 'text', text: await tool.run(given) }] })
  } catch (error) {
    return result({ content: [{ type: 'text', text: (error as Error).message }], isError: true })
  }
}
