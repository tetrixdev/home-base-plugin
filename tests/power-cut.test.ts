/** What is not forced to the disk can be gone, or an empty file, after a power cut. So those files are emptied here, and home base has to start. */
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cli } from './cli.ts'
import { PROGRAMS } from './databases.ts'
import { tempFolder } from './helpers.ts'

/** Which files were written and are not on the disk for certain. */
function lost(log: string): string[] {
  const open = new Set<string>()
  for (const line of readFileSync(log, 'utf8').split('\n').filter(Boolean)) {
    const [how, one, two] = JSON.parse(line) as [string, string, string]
    if (how === 'wrote') open.add(one)
    else if (how === 'forced') open.delete(one)
    // Of the whole disk.
    else if (how === 'all') open.clear()
    else if (open.delete(one)) open.add(two)
    else open.delete(two)
  }
  return [...open]
}
for (const when of ['first start with an empty folder', 'knowledge just switched on', 'after another start'] as const) test(`a power cut, ${when}: nothing that home base needs is lost`, async (t) => {
  const place = tempFolder(t), folder = join(place, 'data'), log = join(place, 'log'), knows = when !== 'first start with an empty folder'
  mkdirSync(folder, { mode: 0o700 }); writeFileSync(log, '')
  if (knows) symlinkSync(PROGRAMS, join(folder, 'postgres-programs'))
  const more = { NODE_OPTIONS: `--import=${fileURLToPath(new URL('forced.mjs', import.meta.url))}`, FORCED_LOG: log }
  const said = async (args: string) => { const one = cli(t, folder, args, { more }); await one.ended; return one.output() }
  const start = async () => { const one = cli(t, folder, 'start', { more }); await one.sees(/is running at/); return one }
  const answers = async (words: string) => { let now = ''; for (let i = 0; i < 60; i++) { now = await said(words); if (/"ids"|^\[/.test(now)) return now } throw new Error(now) }
  if (knows) await said('knowledge on')
  let one = await start()
  if (knows) await answers('knowledge save --shared {"kind":"note","title":"keep"}')
  if (when === 'after another start') { one.child.kill('SIGTERM'); await one.ended; one = await start(); await answers('knowledge find --shared keep') }
  one.child.kill('SIGKILL'); await one.ended
  const gone = lost(log).filter((path) => path.startsWith(`${folder}/`) && existsSync(path))
  assert.ok(readFileSync(log, 'utf8').includes(folder), 'this test sees what is written')
  for (const path of gone) { const { mode } = statSync(path); chmodSync(path, 0o600); writeFileSync(path, ''); chmodSync(path, mode) }
  const next = await start().catch((error) => { throw new Error(`does not start without ${gone.join(', ')}: ${error.message}`) })
  if (knows) assert.match(await answers('knowledge find --shared keep').catch((error) => { throw new Error(`not without ${gone.join(', ')}: ${error.message}`) }), /keep/)
  next.child.kill('SIGTERM'); await next.ended
})
