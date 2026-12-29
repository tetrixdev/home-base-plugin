/**
 * Dictation with the real Claude Code and its own sign-in, by hand:
 *   node tests/real-claude/dictate.ts <folder it may work in> <data folder> <dutch|english> <recording>...
 * Recordings are raw: 24 kHz, 16 bit, one channel. A question of Claude ends it: that is for the person.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { findClaude } from '../../src/claude.ts'
import type { Language } from '../../src/claude-terminal.ts'
import { Dictation } from '../../src/dictation.ts'
import { OwnFolders } from '../../src/own-folders.ts'
import { Store } from '../../src/store.ts'
import { SoundPrograms } from '../../src/sound-programs.ts'

const [folder, data, language, ...recordings] = process.argv.slice(2) as [string, string, Language, ...string[]]
mkdirSync(data, { recursive: true })
const programs = new SoundPrograms(data, process.env)
if (!programs.find()) await programs.fetch()
const begin = performance.now()
const since = (from: number) => `${Math.round(performance.now() - from)} ms`
const dictation = new Dictation(findClaude(process.env)!, folder, language, programs.find()!, { env: process.env, umask: 0o022, own: new OwnFolders(new Store(data), process.env) })
try {
  await dictation.ready(async () => { console.log('Claude asks whether it may trust the folder.'); return false })
  console.log('ready after', since(begin))
  for (const recording of recordings) {
    const sound = readFileSync(recording)
    const started = performance.now()
    const listening = dictation.listen()
    for (let at = 0; at < sound.length; at += 960) {
      dictation.hear(sound.subarray(at, at + 960))
      await new Promise((next) => setTimeout(next, Math.max(0, started + (at + 960) / 48 - performance.now())))
    }
    await listening
    const ended = performance.now()
    console.log(JSON.stringify({ recording, text: await dictation.finish(), after: since(ended) }))
  }
} finally {
  await dictation.close()
}
