/**
 * The check after every change: types and tests, side by side. With "all", for before a push: also the slow ones.
 * One at a time on a computer: two make each other's tests fail, those with sound first of all.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SLOW = ['setup.test.ts', 'real-claude.test.ts', 'containers-all.test.ts']
/** Sound goes at the speed of speech. Beside the others, words got lost now and then, so these come after them. */
const SOUND = ['voice.test.ts', 'voice-browser.test.ts', 'claude-code.test.ts', 'call.test.ts', 'call-browser.test.ts', 'http2-browser.test.ts']
/** These take longest, so they begin first and nobody waits for them at the end. */
const LONG = ['containers-all.test.ts', 'real-claude.test.ts', 'chat-owner-browser.test.ts', 'messages.test.ts', 'install.test.ts', 'address-browser.test.ts', 'setup.test.ts', 'commands.test.ts']
/**
 * Files. Each has several tests side by side, so 11 or more was slower, and tests began to fail (20 cores).
 * On fewer cores (`taskset`) fewer: 8 on 10 cores gave another failure in each run, of a test that passes alone.
 */
const AT_A_TIME = Math.max(1, Math.min(8, Math.floor(availableParallelism() * .4)))
/** Seconds. Usually it needs far less, but others can be busy on this computer too. */
const LIMIT = AT_A_TIME < 8 ? 300 : 180
const all = process.argv[2] === 'all'

/** The system lets go of it when whoever holds it is gone, however that ended. */
const LOCK = '/tmp/home-base-check.lock'
const ENDS_WITH_US = ['--pdeathsig', 'TERM']
/** Somebody above us can have taken it already, with `flock <that file> npm run check`. */
function haveTurn(): boolean {
  for (let pid = 'self'; pid !== '0'; pid = /^PPid:\s*(\d+)$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))![1]!) {
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`)) try { if (readlinkSync(`/proc/${pid}/fd/${fd}`) === LOCK) return true } catch { /* closed meanwhile */ }
    } catch { /* not ours to look at */ }
  }
  return false
}
if (!haveTurn()) {
  const turn = (...how: string[]) => spawnSync('setpriv', [...ENDS_WITH_US, 'flock', ...how, LOCK, 'setpriv', ...ENDS_WITH_US, process.execPath, ...process.argv.slice(1)], { stdio: 'inherit' }).status ?? 1
  const BUSY = 75
  let code = turn('--nonblock', '--conflict-exit-code', String(BUSY))
  if (code === BUSY) {
    console.log('Waiting for another check on this computer.')
    code = turn()
  }
  process.exit(code)
}

// The folders of the tests are in one of our own. A check that was stopped leaves it behind; now that it is our turn, nobody uses that one.
const FOLDER = join(tmpdir(), 'home-base-check-')
const drop = (folder: string) => { try { rmSync(folder, { recursive: true, force: true }) } catch { /* not ours, or still being written: the next one */ } }
// Only folders: a file with a name like that can be the turn of somebody who tests.
for (const each of readdirSync(tmpdir(), { withFileTypes: true })) if (each.isDirectory() && join(tmpdir(), each.name).startsWith(FOLDER)) drop(join(tmpdir(), each.name))
const folder = mkdtempSync(FOLDER)

const cwd = fileURLToPath(new URL('..', import.meta.url))
/** The commit that is tested, or null when files here differ from it. */
const git = (...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout?.trim() ?? ''
const tested = () => git('status', '--porcelain') === '' ? git('rev-parse', 'HEAD') || null : null
const commit = tested()
/** Tests that were left out. Then nobody knows whether this commit passes. */
let notRun = 0
const run = (name: string, args: string[]) => new Promise<boolean>((done) => {
  const begin = Date.now()
  // Whatever happens to us, also Ctrl+C or being killed, it does not go on alone.
  const child = spawn('setpriv', [...ENDS_WITH_US, process.execPath, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: folder, NODE_OPTIONS: '' } })
  let output = ''
  let late = false
  const limit = setTimeout(() => { late = true; child.kill() }, LIMIT * 1000)
  child.stdout.on('data', (data) => (output += data))
  child.stderr.on('data', (data) => (output += data))
  child.on('close', (code) => {
    clearTimeout(limit)
    const seconds = ((Date.now() - begin) / 1000).toFixed(1)
    const count = output.match(/^ℹ pass \d+/m)?.[0].slice(2) ?? ''
    const good = code === 0 && !late
    console.log(late ? `STOPPED ${name} after ${LIMIT} s: too slow, which says nothing about whether they pass` : `${good ? 'ok    ' : 'FAILED'} ${name} ${count} (${seconds} s)`)
    if (!good) console.log(output)
    // Not run is not passed: said by name, also when all others are good.
    else for (const line of output.match(/^ *﹣.*$/gm) ?? []) { notRun++; console.log(`NOT RUN ${line.trim()}`) }
    done(good)
  })
})
const place = (name: string) => LONG.includes(name) ? LONG.indexOf(name) : LONG.length
const tests = readdirSync(`${cwd}/tests`).filter((name) => name.endsWith('.test.ts') && (all || !SLOW.includes(name))).sort((a, b) => place(a) - place(b))
const files = (sound: boolean) => tests.filter((name) => SOUND.includes(name) === sound).map((name) => `tests/${name}`)
const results = await Promise.all([
  run('types', ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json']),
  run('tests', ['scripts/tests.ts', String(AT_A_TIME), ...files(false)]),
])
results.push(await run('tests with sound', ['scripts/tests.ts', '2', ...files(true)]))
drop(folder)
if (!all) console.log(`Not run: ${SLOW.join(', ')}. Before a push: npm run check all`)
const good = results.every(Boolean)
// Also a file that git was told not to look at.
const whole = notRun === 0 && git('ls-files', 'tests/*.test.ts').split('\n').every((name) => tests.includes(name.slice('tests/'.length)))
// What scripts/to-live.sh asks for: that all tests passed on exactly this commit. A later failure takes it back.
if (all && commit && (!good || (whole && tested() === commit))) git('update-ref', ...(good ? [] : ['-d']), `refs/passed/${commit}`, ...(good ? [commit] : []))
if (all) console.log(good && whole && commit && tested() === commit ? `Passed, noted for ${commit}` : 'Not noted as passed: it failed, a test was left out, or there are files here that are not in the commit.')
process.exitCode = good ? 0 : 1
