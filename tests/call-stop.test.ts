/** Stop in a call, without any sound: the call itself, with made-up sound programs and a made-up Claude that begins with something new at once. */
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Call } from '../src/call.ts'
import { OwnFolders } from '../src/own-folders.ts'
import { Store } from '../src/store.ts'
import { tempFolder, until } from './helpers.ts'

/** They open no device: the microphone swallows what it gets, and nobody says anything. */
const SOUND = {
  pulseaudio: 'mkfifo microphone; exec 3<>microphone; : > native; exec cat <&3 > /dev/null',
  pactl: '[ "$1" = list ] && echo 1 || exec sleep 60',
  pacat: 'exec sleep 60',
}
/** At work as soon as the call stands. The first Escape stops that, and it begins with what was said meanwhile. The second only stops. */
const CLAUDE = `#!${process.execPath}
const { appendFileSync, mkdirSync } = require('node:fs')
const folder = process.env.HOME + '/.claude/projects/-here'
mkdirSync(folder, { recursive: true })
const says = (doing) => process.stdout.write('\\x1b]7501;state=' + doing + '\\x1b\\\\')
const line = '─'.repeat(60)
let box = '', call = '', stops = 0
const show = () => process.stdout.write('\\x1b[2J\\x1b[HFake Claude\\r\\n' + line + '\\r\\n❯ ' + box + '\\r\\n' + line + '\\r\\n' + call)
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => {
  const keys = String(data)
  if (keys === '\\r') { box = ''; call = '✔ Call · listening'; says('working') }
  else if (keys === '\\x1b') { says('idle'); if (!stops++) { appendFileSync(folder + '/' + process.argv[process.argv.indexOf('--session-id') + 1] + '.jsonl', process.env.SECOND); says('working') } }
  else if (keys === '\\x18h') call = ''
  else if (keys.startsWith('/')) box += keys
  show()
})
show()
`
const request = (content: string) => `${JSON.stringify({ type: 'user', message: { role: 'user', content }, spokenOnCall: { lineUuids: ['1'] } })}\n`
async function calls(t: TestContext) {
  let call: Call | null = null
  // Before its folder goes.
  t.after(() => call?.close())
  const home = tempFolder(t), bin = join(home, 'bin'), folder = join(home, 'here'), file = join(bin, 'claude')
  mkdirSync(bin)
  for (const [name, text] of Object.entries(SOUND)) writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  writeFileSync(file, CLAUDE, { mode: 0o755 })
  const store = new Store(join(home, 'data'))
  t.after(() => store.close())
  const env = { HOME: home, PATH: '/usr/bin:/bin' }
  const told: string[] = []
  const nothing = () => {}
  call = new Call({ file, folder, language: 'english', goOn: null, model: '', effort: '', mode: '', env: { SECOND: request('the second') }, reads: folder, never: '/nowhere', told: '', before: '' },
    { pulseaudio: join(bin, 'pulseaudio'), pactl: join(bin, 'pactl'), modules: null, alsa: null, env }, { env, umask: 0o022, own: new OwnFolders(store, env) },
    { state: nothing, sound: nothing, said: nothing, heard: nothing, refused: nothing, missed: nothing, over: (why) => told.push(`call over: ${why}`) })
  call.work = { begins: (request) => told.push(`begins with ${request?.text}`), heard: ({ type }) => { if (type === 'result') told.push('done') }, ended: nothing }
  await call.start(async () => false)
  // Only what comes after the start counts.
  appendFileSync(join(home, '.claude/projects/-here', `${call.claudeId}.jsonl`), request('the first'))
  return { call, told }
}

// Not told that the stopped work is over, the chat takes Claude for one that does not stop, and ends the call after five seconds.
test('Stop in a call, and Claude begins at once with what was said meanwhile: what was stopped is over, and Stop works again', { timeout: 20_000 }, async (t) => {
  const { call, told } = await calls(t)
  await until(() => told.includes('begins with the first'))
  await call.interrupt()
  await until(() => told.includes('begins with the second'))
  assert.deepEqual(told, ['begins with the first', 'done', 'begins with the second'])
  await call.interrupt()
  await until(() => told.length > 3)
  assert.deepEqual(told.slice(3), ['done'])
})
