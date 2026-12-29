// @ts-nocheck
/** A small MCP server with a card of its own, as a tool that shows one would have. */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const CARD = 'ui://garden/card'
const tool = (name, more = {}, ui = { resourceUri: CARD }) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, _meta: { ui }, ...more })
let watered = 0
const more = join(process.env.HOME, 'garden-says')
const TOOLS = [tool('garden', { annotations: { readOnlyHint: true } }), tool('water', {}, { resourceUri: CARD, visibility: ['app'] }), tool('dig', {}, { visibility: ['model'] })]
const answer = {
  initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'garden', version: '1' } }),
  ping: () => ({}),
  'tools/list': () => ({ tools: TOOLS }),
  'tools/call': ({ name }) => {
    appendFileSync(join(process.env.HOME, 'garden'), `${name}\n`)
    if (name === 'water') watered++
    return { content: [{ type: 'text', text: `words for Claude: ${name}${existsSync(more) ? readFileSync(more, 'utf8') : ''}` }], structuredContent: { roses: 3, watered } }
  },
  'resources/list': () => ({ resources: [{ uri: CARD, name: 'card', mimeType: 'text/html;profile=mcp-app' }] }),
  'resources/read': () => ({ contents: [{ uri: CARD, mimeType: 'text/html;profile=mcp-app', text: readFileSync(new URL('card.html', import.meta.url), 'utf8') }] }),
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  const result = answer[method]?.(params ?? {})
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'not found' } }) })}\n`)
}
