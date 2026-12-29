/** A terminal that closes. With the real command, because the shell in it sees what Node.js forgets. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cli } from './cli.ts'
import { tempFolder } from './helpers.ts'

const answers = async (output: string) => (await fetch(/http:\/\/localhost:\d+/.exec(output)![0])).status

test('the terminal closes: home base ends neatly, also when its surroundings speak of nohup', { timeout: 20_000 }, async (t) => {
  const running = cli(t, join(tempFolder(t), 'data'), 'start', { more: { HOME_BASE_NOHUP: 'yes' } })
  await running.sees(/is running at/)
  running.child.kill('SIGHUP')
  assert.equal(await running.ended, 0)
})
test('started with nohup, home base goes on when the terminal closes, and can still be stopped', { timeout: 20_000 }, async (t) => {
  const home = fileURLToPath(new URL('../home-base', import.meta.url))
  const running = cli(t, join(tempFolder(t), 'data'), `${home} start`, { at: 'nohup' })
  await running.sees(/is running at/)
  running.child.kill('SIGHUP')
  // Nothing should happen, and that can only be seen by giving it some time.
  assert.equal(await Promise.race([running.ended, wait(500, 'goes on')]), 'goes on')
  assert.equal(await answers(running.output()), 200)
  running.child.kill('SIGTERM')
  assert.equal(await running.ended, 0)
})
