// @ts-nocheck
/** Stands in for the server that `claude` talks to, on this machine only. Answers by the last word a person said. */
import http from 'node:http'

const wait = (ms) => new Promise((next) => setTimeout(next, ms))
const TOOLS = {
  // Whatever a test wants, given beforehand.
  use: () => last.tool,
  peek: () => ['Read', { file_path: last.at }],
  cat: () => ['Bash', { command: `cat ${last.at}`, description: 'Look' }],
  read: ({ path }) => ['Read', { file_path: path }],
  write: ({ path }) => ['Write', { file_path: `${path}.new`, content: 'x' }],
  edit: ({ path }) => ['Edit', { file_path: path, old_string: 'milk', new_string: 'tea' }],
  background: ['Bash', { command: 'sleep 40; touch never.txt', description: 'Run beside', run_in_background: true }],
  helper: ['Agent', { description: 'Look around', prompt: 'slow inside', subagent_type: 'general-purpose', run_in_background: false }],
  beside: ['Agent', { description: 'Ask later', prompt: 'asking inside', subagent_type: 'general-purpose', run_in_background: true }],
  // A helper that starts a command of its own and waits for it.
  waiter: ['Agent', { description: 'Wait for a build', prompt: 'nap inside', subagent_type: 'general-purpose', run_in_background: true }],
  nap: ['Bash', { command: 'sleep 20; echo built', description: 'Build', run_in_background: true }],
  quick: ['Agent', { description: 'Count the roses', prompt: 'roses inside', subagent_type: 'general-purpose', run_in_background: true }],
  asking: ['Bash', { command: 'touch asked.txt', description: 'Make a file' }],
  timer: ['CronCreate', { cron: '0 9 1 1 *', prompt: 'look at the roses', recurring: false }],
  garden: ['mcp__garden__garden', {}],
  people: ['mcp__hbc__people', {}],
  add: ['mcp__hbc__add_person', { name: 'Robin' }],
  permission: ['Bash', { command: 'touch made.txt', description: 'Make a file' }],
  twice: ['Bash', { command: 'touch twice.txt', description: 'Make a file' }],
  slow: ['Bash', { command: 'sleep 2; touch late.txt', description: 'Take a while' }],
  question: ['AskUserQuestion', { questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }] }],
}
/** What it was sent: all texts of the person, per request. */
export const seen = []
/** Which model, and how hard it has to think. */
export const wanted = []
/** The last request as it came, and what `peek` and `cat` look at. */
export const last = { asked: null, at: '', tool: null }
/** What was answered with a tool already. Each test begins without: they say the same words. */
export const used = new Set()
export const api = http.createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  let asked = {}
  try { asked = JSON.parse(body) } catch { /* not for us */ }
  if (!/\/v1\/messages(\?|$)/.test(req.url)) { res.setHeader('content-type', 'application/json'); return res.end('{}') }
  const parts = (message) => Array.isArray(message?.content) ? message.content : [{ type: 'text', text: message?.content }]
  const messages = asked.messages ?? []
  const texts = messages.filter(({ role }) => role === 'user').flatMap(parts).filter(({ type, text }) => type === 'text' && !/^\s*<system-reminder|^\[/.test(text)).map(({ text }) => text.trim())
  const main = asked.tools?.some(({ name }) => name === 'Bash')
  if (main) { seen.push(texts); last.asked = asked; wanted.push([asked.model, asked.output_config?.effort]) }
  const path = /\\"(\/[^"]*notes\.txt)\\" \(/.exec(JSON.stringify(messages))?.[1]
  const said = texts.at(-1) ?? ''
  const results = parts(messages.at(-1)).filter(({ type }) => type === 'tool_result')
  // Once: when something beside the conversation is done, Claude asks again with the same last words.
  const again = main && said.startsWith('twice') && results.length && !used.has(`${said} again`)
  if (again) used.add(`${said} again`)
  const made = again ? TOOLS.twice : main && !results.length && !used.has(said) ? TOOLS[said.split(' ')[0]] : undefined
  if (made) used.add(said)
  const tool = typeof made === 'function' ? made({ path }) : made
  const base = { id: `msg_${Math.random().toString(36).slice(2)}`, type: 'message', role: 'assistant', model: asked.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
  if (!asked.stream) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ ...base, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })) }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (type, more = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`)
  event('message_start', { message: base })
  let index = 0
  if (tool) {
    event('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${base.id}`, name: tool[0], input: {} } })
    event('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool[1]) } })
  } else {
    // As the real one: the words of a thought come only when they were asked for.
    if (said === 'weigh') {
      event('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } })
      await wait(100)
      if (asked.thinking?.display === 'summarized') event('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: 'I weigh it.' } })
      event('content_block_delta', { index, delta: { type: 'signature_delta', signature: 'c2ln' } })
      event('content_block_stop', { index: index++ })
    }
    event('content_block_start', { index, content_block: { type: 'text', text: '' } })
    const words = said.startsWith('long') && !results.length ? Array.from({ length: 200 }, (_, i) => `word${i} `) : [`heard ${said}`, results.length ? ` with ${JSON.stringify(results.at(-1).content)}` : '']
    for (const text of words) {
      if (res.destroyed) return
      event('content_block_delta', { index, delta: { type: 'text_delta', text } })
      if (words.length > 2) await wait(50)
    }
  }
  event('content_block_stop', { index })
  event('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
  event('message_stop')
  res.end()
})
