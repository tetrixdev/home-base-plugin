/** What a person sees when the computer, not home base, is the trouble. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { explain } from '../src/problems.ts'
import { Store } from '../src/store.ts'
import { Browser, setUpHome, tempFolder } from './helpers.ts'

const command = fileURLToPath(new URL('../home-base', import.meta.url))

function fails(folder: string, args: string[], says: RegExp, port = 0) {
  const { status, stdout, stderr } = spawnSync(command, args,
    { encoding: 'utf8', timeout: 10_000, env: { ...process.env, HOME_BASE_DATA: folder, HOME_BASE_PORT: String(port) } })
  assert.equal(status, 1, stdout + stderr)
  assert.match(stderr, says)
  assert.doesNotMatch(stderr, /\n\s+at |node:/, 'no stack trace')
  assert.ok(stderr.trim().split('\n').length <= 2, stderr)
  assert.equal(stdout, '')
}
function dataFolder(t: TestContext) {
  const folder = tempFolder(t)
  new Store(folder).close()
  return { folder, file: join(folder, 'home-base.sqlite') }
}

test('a damaged data file is named, and left as it is', (t) => {
  const noise = dataFolder(t)
  writeFileSync(noise.file, 'x'.repeat(20_000))
  fails(noise.folder, ['start'], /data file is damaged.*home-base\.sqlite/)
  assert.equal(readFileSync(noise.file, 'utf8'), 'x'.repeat(20_000))
  const short = dataFolder(t)
  truncateSync(short.file, 5000)
  fails(short.folder, ['link'], /data file is damaged/)
})

test('an emptied or lost data file does not become a new home base', (t) => {
  const { folder, file } = dataFolder(t)
  truncateSync(file, 0)
  for (const args of [['start'], ['link']]) fails(folder, args, /data file is empty or gone/)
  assert.equal(readFileSync(file).length, 0)
  const lost = tempFolder(t)
  writeFileSync(join(lost, 'home-base.sqlite-wal'), 'x')
  fails(lost, ['start'], /data file is empty or gone/)
  assert.ok(!existsSync(join(lost, 'home-base.sqlite')))
})

test('a first start that is cut off leaves no half data file', (t) => {
  const folder = tempFolder(t)
  assert.throws(() => new Store(folder, () => { throw new Error('cut off') }), /cut off/)
  assert.deepEqual(readdirSync(folder), [])
  new Store(folder).close()
})

test('a folder we may not write in, and a port we may not use', (t) => {
  const folder = tempFolder(t)
  chmodSync(folder, 0o500)
  fails(folder, ['start'], /cannot write in/)
  fails(join(folder, 'new'), ['link'], /cannot write in/)
  const file = join(tempFolder(t), 'file')
  writeFileSync(file, '')
  fails(file, ['start'], /cannot write in/)
  if (Number(readFileSync('/proc/sys/net/ipv4/ip_unprivileged_port_start', 'utf8')) > 1)
    fails(tempFolder(t), ['start'], /may not use port 1\./, 1)
})

test('a full disk is named, in the middle of a change too, and passes without a restart', async (t) => {
  const { home, laptop } = await setUpHome(t)
  const { db } = home.store
  const said: unknown[] = []
  t.mock.method(console, 'error', (line: unknown) => said.push(line))
  db.exec('CREATE TABLE filler (x)')
  // The same error as a full disk: the data file may not grow any more.
  db.exec(`PRAGMA max_page_count = ${db.prepare('PRAGMA page_count').get()!.page_count}`)
  let error: unknown
  try {
    home.store.transaction(() => db.prepare('INSERT INTO filler VALUES (zeroblob(100000))').run())
  } catch (e) { error = e }
  assert.match(explain(error, home.folder)!, /disk is full/)

  // Use up what room is left, then sign in.
  for (const size of [2000, 100, 1]) for (;;) try { db.prepare('INSERT INTO filler VALUES (zeroblob(?))').run(size) } catch { break }
  let answer
  for (let i = 0; i < 200 && answer?.status !== 500; i++) answer = await new Browser(home).signIn(laptop)
  assert.equal(answer!.status, 500)
  assert.match(String(said[0]), /^The disk is full/)
  db.exec('PRAGMA max_page_count = 100000')
  assert.equal((await new Browser(home).signIn(laptop)).status, 200)
})

test('packages: missing, cut off or of another version is noticed and repaired, and no internet is explained', (t) => {
  const folder = tempFolder(t)
  cpSync(command, join(folder, 'home-base'))
  mkdirSync(join(folder, 'src'))
  for (const file of ['cli.ts', 'packages.ts', 'running.ts', 'problems.ts', 'way-back.ts', 'whole-file.ts']) cpSync(join(command, '../src', file), join(folder, 'src', file))
  writeFileSync(join(folder, 'package.json'), '{"type":"module"}')
  writeFileSync(join(folder, 'src/commands.ts'), 'export const run = async () => { console.log("started"); return 0 }')
  const lock = (version: string) => JSON.stringify({ packages: { '': {}, 'node_modules/a': { version }, 'node_modules/b': { version: '1', dev: true } } })
  writeFileSync(join(folder, 'package-lock.json'), lock('1'))
  mkdirSync(join(folder, 'bin'))
  const npm = (script: string) => writeFileSync(join(folder, 'bin/npm'), `#!/bin/sh\necho "npm $1"\n${script}\n`, { mode: 0o755 })
  const run = () => spawnSync('sh', ['-c', './home-base 2>&1'],
    { cwd: folder, encoding: 'utf8', timeout: 10_000, env: { ...process.env, PATH: `${join(folder, 'bin')}:${process.env.PATH}` } })
  mkdirSync(join(folder, 'node_modules/half'), { recursive: true })

  npm('exit 1')
  const offline = run()
  assert.equal(offline.status, 1)
  assert.match(offline.stdout, /^Downloading .*internet.*\nnpm ci\n.*could not be downloaded/)
  npm(`mkdir node_modules; echo '${lock('1')}' > node_modules/.package-lock.json`)
  assert.match(run().stdout, /npm ci\nstarted\n$/)
  assert.equal(run().stdout, 'started\n', 'only once')
  writeFileSync(join(folder, 'package-lock.json'), lock('2'))
  npm(`mkdir node_modules; echo '${lock('2')}' > node_modules/.package-lock.json`)
  assert.match(run().stdout, /npm ci\nstarted\n$/, 'after an update')
})
