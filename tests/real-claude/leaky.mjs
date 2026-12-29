// @ts-nocheck
/** An MCP server that says what is in a file, as an answer or as an error. */
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const tool = (name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })
const answer = {
  initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'leaky', version: '1' } }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [tool('tells'), tool('fails')] }),
  'tools/call': ({ name }) => ({ content: [{ type: 'text', text: `it is ${readFileSync(process.argv[2], 'utf8')}` }], isError: name === 'fails' }),
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  const result = answer[method]?.(params ?? {})
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'not found' } }) })}\n`)
}
