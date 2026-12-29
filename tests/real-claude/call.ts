/**
 * A call with the real Claude Code and its own sign-in, by hand:
 *   node tests/real-claude/call.ts <folder it may work in> <data folder> <dutch|english> <conversation or -> <text of before or -> <recording>...
 * Recordings are raw: 24 kHz, 16 bit, one channel. A question of Claude ends it: that is for the person.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { Call, type State } from '../../src/call.ts'
import type { Language } from '../../src/claude-terminal.ts'
import { findClaude } from '../../src/claude.ts'
import { OwnFolders } from '../../src/own-folders.ts'
import { Store } from '../../src/store.ts'
import { SoundPrograms } from '../../src/sound-programs.ts'

const [folder, data, language, conversation, before, ...recordings] = process.argv.slice(2) as [string, string, Language, string, string, ...string[]]
mkdirSync(data, { recursive: true })
const programs = new SoundPrograms(data, process.env)
if (!programs.find()) await programs.fetch()
const begin = performance.now()
const log = (...what: unknown[]) => console.log(`${((performance.now() - begin) / 1000).toFixed(2)} s`, ...what)
const pause = (ms: number) => new Promise((next) => setTimeout(next, ms))
let state = 'starting' as State
let lastSound = 0
const call = new Call({ file: findClaude(process.env)!, folder, language, goOn: conversation === '-' ? null : conversation, model: '', effort: '', mode: '', env: {}, reads: folder, never: '/nowhere', told: '', before: before === '-' ? '' : readFileSync(before, 'utf8') },
  programs.find()!, { env: process.env, umask: 0o022, own: new OwnFolders(new Store(data), process.env) }, {
    state: (now) => log(state = now),
    sound: () => { if (performance.now() - lastSound > 500) log('its voice'); lastSound = performance.now() },
    heard: (text) => log('heard at once:', text),
    refused: () => log('it names the setting'),
    missed: () => log('part of what was said is lost'),
    said: ({ who, text }) => log(`${who}: ${text}`),
    over: (why) => log('over:', why),
  })
call.work = { begins: (request) => log('begins', request), heard: (frame) => log('work', JSON.stringify(frame).slice(0, 300)), ended: (words) => log('ended', words) }
try {
  await call.start(async () => { log('Claude asks whether it may trust the folder.'); return false })
  log('conversation', call.claudeId)
  for (const recording of recordings) {
    const sound = readFileSync(recording)
    log('speaks', recording)
    const started = performance.now()
    for (let at = 0; at < sound.length; at += 960) {
      call.hear(sound.subarray(at, at + 960))
      await pause(Math.max(0, started + (at + 960) / 48 - performance.now()))
    }
    log('has spoken')
    // Until its answer is over.
    for (let quiet = 0; quiet < 3000 && performance.now() - started < 60_000; quiet = state === 'listening' ? quiet + 50 : 0) await pause(50)
  }
} finally {
  await call.close()
  log('hung up')
}
