/**
 * Dictation of the stand-in, after logs of the real one (2.1.358): records with arecord while the space bar
 * is held, says so far to the right above the box, and puts in the box how long it heard something.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { folderQuestion } from './folder.mjs'

const { HOME: home = '', EDITOR: editor = '' } = process.env
const knows = (/** @type {string} */ name) => existsSync(join(home, name))
const { language, hooks } = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1] ?? '')
let box = ''
/** What stands in the conversation, which the real one draws again when it goes on with it. */
const earlier = process.argv.includes('--resume') && knows('earlier') ? readFileSync(join(home, 'earlier'), 'utf8').replaceAll('\n', '\r\n') : ''
let above = ''
/** @type {any} */
let recorder = null
/** The question about the folder, with "No" chosen, like the real one. */
let choice = knows('asks-trust') ? 1 : null
/** Its settings: what is looked for, and whether a line is chosen. @type {{ typed: string, chosen: boolean } | null} */
let config = null
const LINE = 'setting-on'
/** What it asks in place of the box. */
let dialog = ''
const says = (/** @type {string} */ doing) => process.stdout.write(`\x1b]7501;state=${doing}\x1b\\`)
const wide = () => '─'.repeat(Math.min(100, process.stdout.columns || 100))
const show = () => process.stdout.write(`\x1b[2J\x1b[H${choice !== null
  ? folderQuestion(choice === 0)
  : config ? `  Settings  Status   Config   Usage\r\n  ⌕ ${config.typed}\r\n${config.typed === 'voice' ? `  ❯ Voice requests while locked  ${knows(LINE) ? 'on' : 'off'}\r\n    ⚠ When on, anyone nearby could use a voice call to control this computer.\r\n` : ''}  ${config.chosen ? '↑ to navigate · space to toggle · / to search · esc to close' : '↓ to navigate · ↑ to switch tabs · esc to clear'}`
  : dialog ? `Fake Claude\r\n${above}\r\n${wide()}\r\n ${dialog}\r\n ❯ 1. Yes\r\n   2. No\r\n esc to cancel\r\n${call}`
  : `Fake Claude\r\n${knows('news') ? 'What is new: voice mode no longer loses your first word, and finds the microphone\r\n' : ''}${earlier}${above}\r\n${' '.repeat(80)}◐ medium · /effort\r\n${wide()}\r\n❯ ${box || (recorder ? '' : 'Try "fix lint errors"')}\r\n${wide()}\r\n  ⏵⏵ auto mode on (shift+tab to cycle)\r\n${call}`}`)
const right = (/** @type {string} */ words) => words.padStart(110)
/**
 * And its call: listens by itself, answers with a tone, and keeps what was said as the real one does.
 */
const after = (/** @type {string} */ flag) => process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined
const id = after('--resume') ?? after('--session-id')
let typed = ''
let pasted = ''
/** The answer to what was typed, which its voice then talks about. @type {{ said: string, timer: any } | null} */
let answering = null
let call = ''
/** @type {any} */
let ear = null
const keep = (/** @type {string} */ who, /** @type {string} */ words) => {
  const folder = join(home, '.claude/projects/-here')
  mkdirSync(folder, { recursive: true })
  const content = `[TALK FROM A VOICE CALL - NOT USER INPUT]\n${who} (voice): ${words}`
  const uuid = randomUUID()
  appendFileSync(join(folder, `${id}.jsonl`), `${JSON.stringify({ type: 'queue-operation', content })}\n${JSON.stringify({ type: 'system', subtype: 'voice_call_talk', isMeta: true, content, uuid, origin: { kind: 'voice-call' } })}\n`)
  appendFileSync(join(home, 'kept', String(id)), '')
  return uuid
}
/** @param {...object} rows */
const writes = (...rows) => appendFileSync(join(home, '.claude/projects/-here', `${id}.jsonl`), rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
const pause = (/** @type {number} */ ms) => new Promise((go) => setTimeout(go, ms))
/** Runs a hook as the real one does, and gives what it answers. @param {string} name @param {object} input */
const hook = (name, input) => new Promise((answered) => {
  const [one] = hooks?.[name]?.[0]?.hooks ?? []
  if (!one) return answered(null)
  let said = ''
  const child = spawn(one.command, one.args, { stdio: ['pipe', 'pipe', 'ignore'] })
  asked = child
  child.stdout.on('data', (data) => { said += data })
  child.on('close', () => { asked = null; answered(said ? JSON.parse(said) : null) })
  child.stdin.end(JSON.stringify({ hook_event_name: name, session_id: id, ...input }))
})
/** @type {any} */
let asked = null
let stopped = false
/** What was said becomes a request, and is carried out: `works` in the home folder says for how long, `asks` whether it asks first. */
async function works(/** @type {string} */ words, /** @type {string} */ uuid) {
  const tool = `toolu_${randomUUID()}`
  stopped = false
  await pause(300)
  says('working')
  writes({ type: 'user', message: { role: 'user', content: words }, promptSource: 'queued', permissionMode: 'auto', spokenOnCall: { lineUuids: [uuid] }, uuid: randomUUID() },
    { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'Write', input: { file_path: '/here/tree', content: 'oak' } }] } })
  let allowed = true
  if (knows('asks')) {
    dialog = 'Do you want to create tree?'
    says('blocked')
    show()
    allowed = (await hook('PermissionRequest', { tool_name: 'Write', tool_input: { file_path: '/here/tree', content: 'oak' }, permission_suggestions: [] }))?.hookSpecificOutput?.decision?.behavior === 'allow'
    dialog = ''
    says('working')
    show()
  }
  for (let left = Number(readFileSync(join(home, 'works'), 'utf8')) || 100; left > 0 && !stopped; left -= 50) await pause(50)
  if (stopped) {
    writes({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })
    return says('idle')
  }
  writes({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: allowed ? 'Made it' : 'Not allowed', is_error: !allowed }] } },
    { type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: allowed ? 'The file tree is there.' : 'I did not make it.' }] } })
  await hook('Stop', { background_tasks: [], session_crons: [] })
  writes({ type: 'system', subtype: 'turn_duration', durationMs: 100 })
  says('idle')
}
const stands = (/** @type {string} */ now) => { call = now && `  ${now === 'connecting…' ? '…' : '✔'} Call · ${now} · ctrl+x m to mute · ctrl+x h to hang up`; show() }
function calls() {
  if (knows('no-microphone')) { above = '∷ No microphone found. Connect one, then run /voice call.'; return show() }
  stands('connecting…')
  setTimeout(() => {
    stands('listening')
    let ms = 0
    let quiet = 0
    let rest = Buffer.alloc(0)
    ear = spawn('arecord', ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '16000', '-c', '1'], { stdio: ['ignore', 'pipe', 'ignore'] })
    ear.stdout.on('data', (/** @type {Buffer} */ more) => {
      const data = Buffer.concat([rest, more])
      rest = data.subarray(data.length - data.length % 320)
      if (!call.includes('listening')) return
      for (let i = 0; i + 320 <= data.length; i += 320) {
        let top = 0
        for (let j = i; j < i + 320; j += 2) top = Math.max(top, Math.abs(data.readInt16LE(j)))
        if (top > 300) { ms += 10; quiet = 0 } else quiet += 10
        // Also when nobody stops for breath.
        if (ms < 200 || (quiet < 300 && ms < 1500)) continue
        const heard = ms
        ms = 0
        const uuid = keep('User', `${language} ${heard} ms`)
        above = `User (voice): ${language} ${heard} ms`
        if (knows('works') && !knows('locked')) void works(`${language} ${heard} ms`, uuid)
        stands('thinking')
        setTimeout(() => {
          keep('Claude', knows('locked') ? 'Dat kan niet, want ik zie niet of je computer vergrendeld is. Zet “Voice requests while locked” aan.' : `I heard ${heard} ms`)
          stands('speaking')
          const tone = Buffer.alloc(2 * 24_000)
          for (let j = 0; j < 24_000; j++) tone.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 500 * j / 24_000)), j * 2)
          const mouth = spawn('aplay', ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '24000', '-c', '1'], { stdio: ['pipe', 'ignore', 'ignore'] })
          mouth.stdin.end(tone)
          mouth.on('exit', () => { if (call) stands('listening') })
        }, 200)
        return
      }
    })
  }, 300)
}
function hangsUp() {
  ear?.kill()
  ear = null
  above = '⎿ Ended the call.'
  stands('')
}
let loud = 0
/** @type {any} */
let gap
/** All that record: also the first, when the space bar is let go before the second hears anything. */
const open = new Set()
const opens = () => {
  const one = spawn('arecord', ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '16000', '-c', '1'], { stdio: ['ignore', 'pipe', 'ignore'] })
  open.add(one)
  one.on('exit', () => open.delete(one))
  return one
}
let first = true
async function record() {
  loud = 0
  above = right('listening…')
  const mine = recorder = opens()
  show()
  // The first time it opens a second one, and only then lets go of this one.
  if (first) {
    first = false
    await new Promise((go) => setTimeout(go, 160))
    if (recorder !== mine) return
    recorder = opens()
    recorder.stdout.once('data', () => setTimeout(() => mine.kill(), 30))
  }
  let rest = Buffer.alloc(0)
  recorder.stdout.on('data', (/** @type {Buffer} */ more) => {
    const data = Buffer.concat([rest, more])
    rest = data.subarray(data.length - data.length % 320)
    for (let i = 0; i + 320 <= data.length; i += 320) {
      let top = 0
      for (let j = i; j < i + 320; j += 2) top = Math.max(top, Math.abs(data.readInt16LE(j)))
      if (top > 300) loud += 10
    }
  })
}
function released() {
  for (const one of open) one.kill()
  recorder = null
  above = right('Transcribing…')
  show()
  setTimeout(() => {
    above = loud ? '' : '  No audio detected from microphone. Check that the correct input device is selected'
    // Words that could be taken for its own.
    if (loud) box = `${language} ${loud} ms, no microphone, transcribing…`
    show()
  }, 150)
}
process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
await new Promise((go) => setTimeout(go, knows('slow') ? 3000 : 200))
show()
process.stdin.on('data', (/** @type {any} */ data) => {
  if (choice !== null) {
    if (data === '\x1b[B') choice = 0
    else if (data === '\x1b[A') choice = 1
    else if (data === '\r') { if (choice === 1) process.exit(1); choice = null; writeFileSync(join(home, 'answers'), 'trust\n') }
    return show()
  }
  if (config) {
    if (data === '\x1b') config = null
    else if (data === '\x1b[B') config.chosen = true
    else if (data === ' ' && config.chosen) { if (knows(LINE)) rmSync(join(home, LINE)); else writeFileSync(join(home, LINE), '') }
    else config.typed += data
    return show()
  }
  if (data === '\x18h') return call ? hangsUp() : undefined
  if (data === '\x1b') {
    stopped = true
    asked?.kill()
  }
  // A text as a whole, which can come in pieces.
  if (pasted || data.startsWith('\x1b[200~')) {
    pasted += data
    if (!pasted.endsWith('\x1b[201~')) return
    typed = pasted.slice(6, -6)
    pasted = ''
    box = '[Pasted text]'
    return show()
  }
  // A command is typed first, and Enter comes apart.
  if (data === '\x1b' && answering) {
    clearTimeout(answering.timer)
    // Like the real one: what was stopped stands in the box again.
    typed = answering.said
    box = '[Pasted text]'
    answering = null
    return show()
  }
  if (data === '\x15') { typed = box = ''; return show() }
  if (data.startsWith('/')) { typed += data; box = typed; return show() }
  if (typed && data === '\r') {
    const said = typed
    typed = box = ''
    if (!said.startsWith('/')) {
      appendFileSync(join(home, 'typed'), JSON.stringify(said) + '\n')
      answering = { said, timer: setTimeout(() => { answering = null; keep('Claude', 'There is a short reply in your chat') }, 1500) }
    }
    if (said === '/config') config = { typed: '', chosen: false }
    return said === '/voice call' ? calls() : said === '/voice hangup' ? hangsUp() : show()
  }
  if (/^ +$/.test(data)) {
    if (knows('no-voice')) { above = '  Voice mode needs a Claude.ai account'; return show() }
    if (knows('deaf')) return
    if (knows('cuts') && gap) return
    if (!recorder && !above.includes('Transcribing')) void record()
    // It stops by itself, though the space bar is still held.
    if (knows('cuts')) return void (gap = setTimeout(released, 1200))
    clearTimeout(gap)
    gap = setTimeout(released, 200)
  } else if (data === '\x07') {
    const file = join(home, 'box')
    writeFileSync(file, box)
    spawnSync(editor, [file])
    box = readFileSync(file, 'utf8')
    show()
  } else if (data === '\r') writeFileSync(join(home, 'sent'), box)
})
await new Promise(() => {})
