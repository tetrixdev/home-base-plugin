/**
 * The chat with the real `claude` that is installed here. What it relies on is only partly in
 * Claude's documentation, so this has to pass again with each new version. It runs without a way
 * to the internet, with a home folder and a key made up for it, so nobody's account is used.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findClaude } from '../src/claude.ts'
import { tempFolder } from './helpers.ts'

const claude = findClaude(process.env)
const cornered = spawnSync('unshare', ['-r', '-n', 'true']).status === 0
const skip = !claude ? 'no claude here' : cornered ? false : 'this machine gives no corner without a network (unshare)'

for (const [what, file, tests] of [['the chat', 'run.ts', 7], ['files in the chat', 'files.ts', 5], ['keys', 'keys.ts', 6]] as const)
test(`${what} with the real claude`, { skip }, async (t) => {
  const place = tempFolder(t)
  const { uid, gid } = { uid: process.getuid!(), gid: process.getgid!() }
  // Not as root in there: Claude does not like that.
  const child = spawn('unshare', ['-r', '-n', 'sh', '-c', 'ip link set lo up; exec unshare -U --map-user=$1 --map-group=$2 "$3" "$4" "$5"', 'sh',
    String(uid), String(gid), process.execPath, fileURLToPath(new URL(`real-claude/${file}`, import.meta.url)), dirname(claude!)],
  { env: { HOME: place, PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: place }, timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { said += data })
  const code = await new Promise((done) => child.on('close', done))
  t.diagnostic(spawnSync(claude!, ['--version'], { encoding: 'utf8' }).stdout.trim())
  assert.equal(code, 0, said)
  assert.match(said, new RegExp(`pass ${tests}\\n`))
})
