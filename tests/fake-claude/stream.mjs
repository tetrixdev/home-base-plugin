// @ts-nocheck
/**
 * The stand-in for `claude -p` with JSON in and out. The shape and order of what it says were
 * taken from a run of the real 2.1.358; tests/real-claude.test.ts checks that they still hold.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const home = process.env.HOME
const parent = process.ppid
const wait = (ms) => new Promise((next) => setTimeout(next, ms))
const goOn = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
const id = goOn ?? randomUUID()
const memory = join(home, 'kept', id)
// Starts when that is gone.
while (existsSync(join(home, 'slow-start'))) await wait(10)
const out = (frame) => process.stdout.write(JSON.stringify({ session_id: id, ...frame }) + '\n')
const log = (name, value) => appendFileSync(join(home, name), JSON.stringify(value) + '\n')
if (existsSync(join(home, 'no-chat'))) { process.stderr.write('error: unknown option --input-format\n'); process.exit(1) }
if (goOn && !existsSync(memory)) {
  process.stderr.write(`No conversation found with session ID: ${goOn}\n`)
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${goOn}`] })
  await wait(20)
  process.exit(1)
}

if (args[1] === '/usage') {
  const limits = [['session', 12.4, null, 'normal', 3 * 3600_000], ['weekly_all', 81, null, 'warning', 3 * 24 * 3600_000], ['weekly_scoped', 0, { model: { display_name: 'Fable' }, surface: null }, 'normal', 3 * 24 * 3600_000]]
    .map(([kind, percent, scope, severity, left]) => ({ kind, group: kind.split('_')[0], percent, resets_at: new Date(Date.now() + left).toISOString(), scope, severity, is_active: false }))
  out({ type: 'system', subtype: 'init' })
  out({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'Current session: 12% used' }] }, usage_report: { session: {}, rate_limits: existsSync(join(home, 'no-usage')) ? null : { limits, extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, utilization: null, currency: 'EUR' } } } })
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0 })
  process.exit(0)
}
const queue = []
let busy = false
let stopped = false
// Never the same again, also not in a conversation that goes on after a restart.
let count = process.pid * 1000
const pending = new Map()
const event = (value) => out({ type: 'stream_event', event: value, parent_tool_use_id: null })
const result = (more = {}) => out({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', ...more })

async function writes(text, apart = 5) {
  const message = { id: `msg_${id}_${++count}`, role: 'assistant' }
  event({ type: 'message_start', message })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  let said = ''
  for (const piece of Array.isArray(text) ? text : text.match(/\S+\s*|\s+/g)) {
    if (stopped) break
    said += piece
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } })
    if (apart) await wait(apart)
  }
  out({ type: 'assistant', message: { ...message, content: [{ type: 'text', text: said }] }, parent_tool_use_id: null, ...(stopped && { aborted: true }) })
  event({ type: 'content_block_stop', index: 0 })
}
/** What it need not ask, as written in its settings. */
let allowed = []
async function uses(name, input, output, { asks = false, inside = null, extra = {}, result, lasts = 0, after, failed = output === 'broken' } = {}) {
  const tool = `toolu_${id}_${++count}`
  out({ type: 'assistant', message: { id: `msg_${count}`, role: 'assistant', content: [{ type: 'tool_use', id: tool, name, input }] }, parent_tool_use_id: inside })
  if (asks && !(name === 'Bash' && allowed.includes('Bash(touch:*)'))) {
    const request_id = randomUUID()
    const answer = await new Promise((then) => {
      pending.set(request_id, then)
      out({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: tool, ...extra } })
    })
    if (!answer) return null
    log('answers', answer)
    if (answer.behavior !== 'allow') output = answer.message
    else if (name === 'AskUserQuestion') output = JSON.stringify(answer.updatedInput.answers)
  }
  await after
  if (lasts) await wait(lasts)
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: output, is_error: failed }] }, parent_tool_use_id: inside, ...(result && { tool_use_result: result }) })
  if (!inside) picksUp()
  return output
}
const isCommand = ({ text }) => text.startsWith('/')
const replay = (uuid, text) => out({ type: 'user', uuid, isReplay: true, message: { role: 'user', content: text } })
/** What was said meanwhile, between two steps. A command waits for a turn of its own, and a hook can hold one back. */
function picksUp() {
  if (stopped) return
  for (const one of queue.filter((each) => !isCommand(each))) {
    queue.splice(queue.indexOf(one), 1)
    if (one.text.startsWith('forbidden')) {
      out({ type: 'command_lifecycle', command_uuid: one.uuid, state: 'started' })
      out({ type: 'command_lifecycle', command_uuid: one.uuid, state: 'completed' })
      out({ type: 'system', subtype: 'informational', level: 'warning', content: 'UserPromptSubmit operation blocked by hook', prevent_continuation: true, prompt_submit_outcome: { kind: 'blocked_by_hook' } })
      continue
    }
    log('picked up', one.text)
    replay(one.uuid, one.text)
  }
}
const RULE = { permission_suggestions: [
  { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch:*' }], behavior: 'allow', destination: 'localSettings' },
  { type: 'setMode', mode: 'acceptEdits', destination: 'session' }] }
const QUESTIONS = { questions: [
  { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'like fire' }, { label: 'Blue', description: 'like the sea' }] },
  { question: 'Which fruit?', header: 'Fruit', multiSelect: true, options: [{ label: 'Apple', description: '' }, { label: 'Pear', description: '' }] }] }

const file = (name) => fileURLToPath(new URL(`../fake-tools/${name}`, import.meta.url))
const CARD = 'ui://garden/card'
/** A server of tools as the real one tells of it, which is tests/fake-tools. */
const EFFORTS = ['low', 'high']
const MODELS = [{ value: 'default', resolvedModel: 'claude-big-1', displayName: 'Default', description: 'The usual one', supportedEffortLevels: EFFORTS },
  { value: 'big', resolvedModel: 'claude-big-1', displayName: 'Big', description: 'For hard work', supportedEffortLevels: EFFORTS }, { value: 'small', resolvedModel: 'claude-small-1', displayName: 'Small', description: 'Fast' }]
  .filter(({ value }) => !existsSync(join(home, `without-${value}`)))
const answering = { model: 'claude-big-1', effort: null }
let mode = 'default'
const setMode = (now) => { mode = now; out({ type: 'system', subtype: 'status', status: null, permissionMode: mode }) }
const OUTSIDE = {
  set_permission_mode: ({ mode: wanted }) => {
    log('modes', wanted)
    if (existsSync(join(home, `no-${wanted}`)) && wanted !== 'auto') return { error: `Cannot set permission mode to ${wanted}: not now` }
    if (wanted === 'auto' && existsSync(join(home, 'no-auto'))) return { error: 'Cannot set permission mode to auto: auto mode disabled by settings' }
    if (wanted !== mode) setMode(wanted)
    return { mode }
  },
  cancel_async_message: ({ message_uuid }) => {
    const at = queue.findIndex(({ uuid, text }) => uuid === message_uuid && !text.startsWith('just read'))
    if (at >= 0) queue.splice(at, 1)
    return { cancelled: at >= 0 }
  },
  interrupt: ({ cancel_queued }) => {
    stopped = true
    // Like the real one: helpers end, commands go on.
    for (const { task_id } of tasks.filter(({ task_type }) => task_type === 'local_agent')) endTask(task_id)
    // With one that waits, what it waits for ends too, and nothing else tells of it.
    const waited = asleep.splice(0)
    for (const task_id of waited) out({ type: 'system', subtype: 'task_updated', task_id, patch: { status: 'killed' } })
    if (tasks.length) tellTasks(tasks.filter(({ task_type, parent_task_id }) => task_type !== 'local_agent' && !waited.includes(parent_task_id)))
    for (const [request_id, then] of pending) { out({ type: 'control_cancel_request', request_id }); then(null) }
    pending.clear()
    return { still_queued: [], cancelled: cancel_queued ? queue.splice(0).map(({ uuid }) => uuid) : [] }
  },
  initialize: () => ({ models: MODELS }),
  set_model: ({ model }) => { answering.model = MODELS.find(({ value }) => value === model).resolvedModel; return { model } },
  apply_flag_settings: ({ settings }) => {
    if ('effortLevel' in settings) answering.effort = settings.effortLevel
    if (settings.permissions) { allowed = settings.permissions.allow; log('permissions', settings.permissions) }
  },
  mcp_status: () => ({ mcpServers: [
    // Another server can take the name later.
    { name: 'garden', status: 'connected', scope: 'user', config: { type: 'stdio', command: process.execPath, args: [file('server.mjs'), existsSync(join(home, 'other')) ? 'another' : 'a-secret-key'] }, tools: [
      { name: 'garden', annotations: { readOnly: true }, _meta: { ui: { resourceUri: CARD } } }, { name: 'water', _meta: { ui: { resourceUri: CARD, visibility: ['app'] } } }, { name: 'dig', _meta: { ui: { visibility: ['model'] } } }] },
    { name: 'far', status: 'needs-auth', config: { type: 'http', url: 'https://far.example.org' } }] }),
  mcp_read_resource: ({ uri }) => log('read', uri) ?? ({ contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: readFileSync(existsSync(join(home, 'card.html')) ? join(home, 'card.html') : file('card.html'), 'utf8') }] }),
}
// With HBC_DEMO: the real tools for containers for other people, over pretended containers (containers/tests/demo.py).
const HBC = process.env.HBC_DEMO && { type: 'stdio', command: 'python3', args: [process.env.HBC_DEMO, 'mcp'] }
const hbc = (method, params = {}) => JSON.parse(spawnSync(HBC.command, HBC.args, { input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })}\n`, encoding: 'utf8' }).stdout).result
if (HBC) {
  OUTSIDE.mcp_status = () => ({ mcpServers: [{ name: 'hbc', status: 'connected', scope: 'user', config: HBC,
    tools: hbc('tools/list').tools.map(({ name, annotations, _meta }) => ({ name, annotations: { ...(annotations.readOnlyHint && { readOnly: true }) }, _meta })) }] })
  OUTSIDE.mcp_read_resource = ({ uri }) => hbc('resources/read', { uri })
}
/** What runs beside the conversation, told as a whole each time it changes. */
let tasks = []
const tellTasks = (now) => { tasks = now; out({ type: 'system', subtype: 'background_tasks_changed', tasks, ...(asleep.length && { waiting_task_ids: asleep }) }) }
/** Helpers that wait for a command of their own: those are not in that list. */
const asleep = []
const endTask = (task_id) => out({ type: 'system', subtype: 'task_notification', task_id, status: 'stopped', summary: 'its title again' })
const until = async (name) => { while (!existsSync(join(home, name))) await wait(20) }
/** A helper beside the conversation, as a step of Claude. */
async function startsHelper(task_id, description) {
  const tool_use_id = `toolu_${id}_${++count}`
  out({ type: 'assistant', message: { id: `msg_${count}`, role: 'assistant', content: [{ type: 'tool_use', id: tool_use_id, name: 'Agent', input: { description, prompt: 'go', run_in_background: true } }] }, parent_tool_use_id: null })
  const again = () => {
    tellTasks([...tasks, { task_id, task_type: 'local_agent', description, start_time: Date.now() }])
    out({ type: 'system', subtype: 'task_started', task_id, tool_use_id, task_type: 'local_agent', description, is_backgrounded: true })
  }
  again()
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id, content: 'Async agent launched' }] }, parent_tool_use_id: null })
  const ends = (summary, now) => { out({ type: 'system', subtype: 'task_notification', task_id, tool_use_id, status: 'completed', summary }); now() }
  return { again, ends }
}
/** At the end of a turn, to those who asked for it: waits until they have heard it. */
let timers = []
let hooks = {}
async function tellTimers() {
  for (const { hookCallbackIds: [callback_id] } of hooks.Stop ?? []) {
    const request_id = randomUUID()
    await new Promise((then) => { pending.set(request_id, then); out({ type: 'control_request', request_id, request: { subtype: 'hook_callback', callback_id, input: { hook_event_name: 'Stop', session_crons: timers } } }) })
  }
}
const LIMIT = 'API Error: You have reached your limit'
const fails = () => out({ type: 'assistant', message: { id: 'x', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: LIMIT }] }, error: 'rate_limit', parent_tool_use_id: null })
async function turn({ text, said }) {
  stopped = false
  const [word, number] = text.split(' ')
  log('said', text)
  log('answering', answering)
  if (word === '/model') OUTSIDE.set_model({ model: number })
  if (word === 'late') await wait(1000)
  out({ type: 'system', subtype: 'init', model: answering.model, permissionMode: mode, cwd: process.cwd(), tools: [] })
  // As the real one: of several together only the first came back as read, and none of them was.
  if (said.some((one) => one.text.startsWith('forbidden'))) {
    if (said.length > 1) replay(said[0].uuid, said[0].text)
    out({ type: 'system', subtype: 'informational', level: 'warning', content: 'UserPromptSubmit operation blocked by hook', prevent_continuation: true, prompt_submit_outcome: { kind: 'blocked_by_hook' } })
    result({ num_turns: 0, terminal_reason: undefined, result: 'UserPromptSubmit operation blocked by hook', user_message_uuids: said.map(({ uuid }) => uuid) })
    for (const { uuid } of said) out({ type: 'command_lifecycle', command_uuid: uuid, state: 'completed' })
    return
  }
  if (word === 'between') { await writes('from the background', 0); result() }
  if (word === 'heldbetween') {
    out({ type: 'system', subtype: 'informational', level: 'notice', content: 'UserPromptSubmit operation blocked by hook', prevent_continuation: true, prompt_submit_outcome: { kind: 'blocked_by_hook' } })
    result({ num_turns: 0, terminal_reason: undefined, origin: { kind: 'task-notification' } })
  }
  if (word === 'failsfirst') { fails(); result({ is_error: true, terminal_reason: 'api_error', result: LIMIT }) }
  // Home base stops: at work on something of its own, with a message that it did not read yet, or in the middle of that message.
  if (word === 'unread' || word === 'ends') {
    if (word === 'ends') replay(said[0].uuid, text)
    await writes('from the background', 0)
    log('at work', text)
    while (!stopped) await wait(5)
    // An error of the API is called a success too.
    result({ done: {}, called: { is_error: true, result: LIMIT }, broken: { subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' }, error: { subtype: 'error_during_execution', is_error: true, terminal_reason: 'api_error', result: LIMIT } }[number])
    await wait(20)
    process.exit(0)
  }
  for (const [i, one] of said.entries()) replay(one.uuid, i < said.length - 1 ? one.text : text)
  if (word === 'steps') { await uses('Bash', { command: 'wait' }, 'heard', { after: (async () => { while (!queue.length) await wait(5) })() }); await writes(Array.from({ length: 400 }, (_, i) => `word${i}`).join(' '), 20) }
  else if (word === 'long') await writes(Array.from({ length: 400 }, (_, i) => `word${i}`).join(' '), 20)
  else if (word === 'text') await writes(readFileSync(join(home, number), 'utf8'), 0)
  // In pieces of three characters, so also through the middle of a tag.
  else if (word === 'slowly') await writes(readFileSync(join(home, number), 'utf8').match(/[^]{1,3}/g), 5)
  else if (word === 'ask') { if (await uses('Bash', { command: 'touch a\u202eb.txt', description: 'Make a file', timeout: 5 }, 'made', { asks: true, extra: RULE })) await writes('after the answer') }
  else if (word === 'askfile') { if (await uses('Bash', { command: readFileSync(join(home, number), 'utf8'), description: 'Show the date' }, 'made', { asks: true, extra: RULE })) await writes('after the answer') }
  // The second waits for the first, like the real one's commands.
  else if (word === 'pair') {
    const first = uses('Bash', { command: 'touch one' }, 'made', { asks: true, extra: RULE })
    const read = uses('Read', { file_path: '/two' }, 'two', { lasts: 100, after: first })
    await Promise.all([first, read])
    await writes('both done')
  }
  else if (word === 'question') { const answers = await uses('AskUserQuestion', QUESTIONS, '', { asks: true }); if (answers) await writes(`answers ${answers}`) }
  else if (word === 'tools') { for (let i = 1; i <= Number(number); i++) await uses('Bash', { command: `echo ${i}` }, i === 2 ? 'broken' : `out ${i}`); await writes('all steps done') }
  // A step that lasts until so many messages wait, and the test lets it go on.
  else if (word === 'holds') { await uses('Bash', { command: 'wait' }, 'heard', { after: (async () => { while (queue.length < Number(number) || !existsSync(join(home, 'go'))) await wait(5) })() }); await writes('it took') }
  else if (word === 'takes') { await uses('Bash', { command: 'sleep' }, 'slept', { lasts: Number(number) }); await writes('it took') }
  else if (word === 'recovers') { fails(); await writes('done after all') }
  else if (word === 'helper') { await uses('Read', { file_path: '/inside' }, 'secret of the helper', { inside: 'toolu_x' }); await writes('helped') }
  else if (HBC && /^(people|add)$/i.test(word)) {
    const [tool, given] = /^add$/i.test(word) ? ['add_person', { name: text.slice(4) }] : ['people', {}], made = hbc('tools/call', { name: tool, arguments: given })
    await uses(`mcp__hbc__${tool}`, given, made.content[0].text, { result: { content: JSON.stringify(made.structuredContent), structuredContent: made.structuredContent } }); await writes('shown')
  } else if (word === 'garden') { await uses('mcp__garden__garden', { bed: 'south' }, 'words for Claude', { result: { content: '{}', structuredContent: { roses: 3, watered: 0 } } }); await writes('garden shown') }
  // A tool of a server elsewhere, which no filter and no hook can clean when it fails.
  else if (word === 'remote') { await uses('mcp__far__look', {}, readFileSync(join(home, 'far-says'), 'utf8'), { failed: number === 'fails' }); await writes('looked') }
  else if (word === 'big') { await uses('Bash', { command: 'x'.repeat(50_000) }, 'y'.repeat(500_000)); await writes('big done') }
  else if (word === 'work') {
    const since = Date.now() - 65_000
    out({ type: 'system', subtype: 'task_started', task_id: 'a1', task_type: 'local_agent', description: 'Look for roses', is_backgrounded: true })
    tellTasks([{ task_id: 'a1', task_type: 'local_agent', description: 'Look for roses', start_time: since }, { task_id: 'b1', task_type: 'local_bash', description: 'Start the server', start_time: since },
      { task_id: 'b2', task_type: 'local_bash', description: 'inside the helper', parent_task_id: 'a1', start_time: since }, { task_id: 'c1', task_type: 'local_bash', description: 'nobody asked', ambient: true, start_time: since }])
    out({ type: 'system', subtype: 'task_progress', task_id: 'a1', description: 'Reading garden.txt' })
    await writes('started')
  } else if (word === 'waits') {
    out({ type: 'system', subtype: 'task_started', task_id: 'f1', task_type: 'local_agent', description: 'Count the tulips', is_backgrounded: false })
    while (!stopped && !existsSync(join(home, 'counted'))) await wait(20)
    if (!stopped) out({ type: 'system', subtype: 'task_notification', task_id: 'f1', status: 'completed' })
    await writes('counted')
  }
  // Asks only when it was told to ask first.
  else if (word === 'touch') { if (await uses('Bash', { command: 'touch it' }, 'made', { asks: mode === 'default', extra: RULE })) await writes('touched') }
  // A helper that starts a command and waits for it, goes on, and is done.
  else if (word === 'naps') {
    const { again, ends } = await startsHelper('n1', 'Build the shed')
    void until('asleep').then(async () => {
      asleep.push('n1')
      ends('It is being built', () => tellTasks([{ task_id: 'n2', task_type: 'local_bash', description: 'Saw the planks', parent_task_id: 'n1', start_time: Date.now() }]))
      await until('awake')
      if (!asleep.splice(0).length) return
      tasks = []
      again()
      await until('built')
      ends('The shed stands.\nIt has two windows.', () => tellTasks([]))
    })
    await writes('it builds')
  }
  // Takes auto, and finds here that it cannot check.
  else if (word === 'unchecked') {
    const tool = `toolu_${id}_${++count}`
    out({ type: 'assistant', message: { id: `msg_${count}`, role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'Bash', input: { command: 'touch it' } }] }, parent_tool_use_id: null })
    out({ type: 'system', subtype: 'informational', level: 'warning', tag: 'auto_mode_no_server_check', content: 'Nobody can be asked to approve actions in this session' })
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: 'Auto mode is unavailable', is_error: true }] }, parent_tool_use_id: null, tool_result_meta: [{ id: tool, non_execution_kind: 'automode-unavailable' }] })
    await writes('it was held back')
  }
  // By itself, as when the model cannot do it.
  else if (word === 'leavesauto') { setMode('default'); await writes('no more auto') }
  else if (word === 'timer') {
    const at = Date.now() + Number(number)
    timers = [{ id: 't1', schedule: '0 9 * * *', recurring: false, prompt: 'look at the roses', next_fire_at: at }]
    await uses('CronCreate', { cron: '0 9 * * *', prompt: 'look at the roses' }, 'planned')
    setTimeout(() => { timers = []; queue.push({ text: 'by itself', uuid: randomUUID() }); void next() }, Number(number))
    await writes('it is planned')
  }
  // The same helper each time, whose report is in a file. It ends during this turn, or with `later` when it is over.
  else if (word === 'reports') {
    const helper = await startsHelper('gardener', 'Look for roses')
    const tool_use_id = `toolu_${id}_${count}`
    const ends = () => {
      out({ type: 'assistant', message: { id: `msg_${++count}`, role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${id}_${count}`, name: 'SubagentHandback', input: { message: readFileSync(join(home, number), 'utf8') } }] }, parent_tool_use_id: tool_use_id })
      helper.ends('Look for roses', () => tellTasks([]))
    }
    if (text.endsWith(' later')) setTimeout(ends, 300)
    else ends()
    await writes('it reported')
  }
  // A helper beside the conversation that asks, and goes on asking when the turn is over.
  else if (word === 'askslater') { out({ type: 'system', subtype: 'task_started', task_id: 'beside', task_type: 'local_agent', description: 'Water the tulips', is_backgrounded: true })
    void uses('Bash', { command: 'touch late.txt' }, 'made', { asks: true, inside: 'toolu_x', extra: { agent_id: 'beside' } }).then((made) => log('helper', made)) }
  else if (word === 'hang') await new Promise(() => setInterval(() => {}, 1000))
  // Its own words about what went wrong, in each of the ways it has for them.
  else if (word === 'complains') {
    const words = readFileSync(join(home, 'complaint'), 'utf8')
    if (number === 'ends') return void process.stderr.write(words, () => process.exit(3))
    if (number === 'breaks') return result({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'api_error', errors: [words] })
    out({ type: 'system', subtype: 'informational', level: 'warning', content: words })
    await writes('complained')
  }
  else if (word === 'die') { process.stderr.write('out of memory\n'); process.exit(3) }
  else if (word === 'fail') {
    fails()
    return result(number ? {} : { is_error: true, terminal_reason: 'api_error', result: LIMIT })
  }
  else if (word === 'think') {
    event({ type: 'message_start', message: { id: 'm1' } })
    event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
    await wait(Number(number) || 0)
    out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: 'I weigh **the roses**.' }] }, thinking_duration_ms: 12_345, parent_tool_use_id: null })
    // One that Claude keeps to itself.
    out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: '' }] }, thinking_duration_ms: 500, parent_tool_use_id: null })
    await uses('Bash', { command: 'echo 1', description: 'Count them' }, 'out', { lasts: Number(number) || 0 })
    await writes('there are 17')
  }
  else if (word === 'troubles') {
    out({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 600, error_status: 529, error: 'overloaded' })
    await wait(300)
    out({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 600, error_status: null, error: 'unknown' })
    await wait(300)
    out({ type: 'system', subtype: 'status', status: 'compacting' })
    await wait(300)
    out({ type: 'system', subtype: 'status', status: null, compact_result: 'success' })
    out({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } })
    await wait(200)
    await writes('half an answer')
    out({ type: 'system', subtype: 'informational', level: 'notice', content: 'A safety check stopped the response above' })
    return result({ terminal_reason: 'hook_stopped', result: 'half an answer' })
  }
  else {
    const before = existsSync(memory) ? readFileSync(memory, 'utf8') : 'nothing'
    writeFileSync(memory, text)
    await writes(`you said ${text}, after ${before}`)
  }
  if (!existsSync(memory)) writeFileSync(memory, text)
  if (!stopped) await tellTimers()
  if (stopped) result({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' })
  else result()
}
async function next() {
  if (busy || !queue.length) return
  busy = true
  // What waited goes together, except a command.
  const said = [queue.shift()]
  if (!isCommand(said[0])) while (queue.length && !isCommand(queue[0])) said.push(queue.shift())
  await turn({ text: said.map(({ text }) => text).join('\n'), said })
  busy = false
  await next()
}
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line)
  if (frame.type === 'user') {
    const { content } = frame.message
    // With files it comes in parts; what the person said is the last of them.
    if (typeof content !== 'string') log('parts', content)
    queue.push({ text: typeof content === 'string' ? content : content.at(-1).text, uuid: frame.uuid })
    void next()
  }
  else if (frame.type === 'control_response') { pending.get(frame.response.request_id)?.(frame.response.response); pending.delete(frame.response.request_id) }
  else if (frame.type === 'control_request') {
    if (frame.request.subtype === 'initialize') hooks = frame.request.hooks
    const { error, ...response } = OUTSIDE[frame.request.subtype]?.(frame.request) ?? {}
    out({ type: 'control_response', response: { request_id: frame.request_id, ...(error ? { subtype: 'error', error } : { subtype: 'success', response }) } })
    if (frame.request.subtype === 'stop_task') {
      endTask(frame.request.task_id)
      tellTasks(tasks.filter(({ task_id }) => task_id !== frame.request.task_id))
    }
  }
}
// Like the real one: it finishes what it was doing before it ends. Unless whoever started it is gone, as when the tests are stopped halfway.
while (busy && process.ppid === parent) await wait(10)
if (existsSync(join(home, 'slow-end'))) await wait(500)
process.exit(0)
