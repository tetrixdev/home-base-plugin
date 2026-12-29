/** Installing, updating and asking after its health, with a stand-in for the service manager. */
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cli } from './cli.ts'
import { FAKE_CLAUDE, tempFolder, until } from './helpers.ts'
import { soundPrograms } from './sound-programs.ts'
import { dropOldCopy } from '../src/data-copy.ts'
import { takeLock } from '../src/running.ts'
import { Store } from '../src/store.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const SYSTEM = fileURLToPath(new URL('fake-system', import.meta.url))
const secretOf = (text: string) => /#setup=([\w-]{43})/.exec(text)?.[1]

const homes: string[] = []
/** What runs with this home folder. */
const running = (home: string) => readdirSync('/proc').filter((pid) => {
  try { return /^\d+$/.test(pid) && readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`HOME=${home}`) } catch { return false }
}).map(Number)
/** Not only the server: an update that still goes on would start another one. */
async function endAll(home: string): Promise<void> {
  // A program that is just starting shows no surroundings yet, so one look without any can have missed it.
  for (let without = 0; without < 5;) {
    const pids = running(home)
    without = pids.length ? 0 : without + 1
    for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    await new Promise((next) => setTimeout(next, 20))
  }
}
after(() => { assert.deepEqual(homes.flatMap(running), [], 'nothing that was started here still runs') })

/** A computer of its own: a home folder, and a copy of home base if asked. */
function computer(t: TestContext, { at = join(root, 'home-base'), settings = {} as Record<string, string> } = {}) {
  let home = ''
  // Before the folder is made, because these run in order.
  t.after(() => endAll(home))
  home = join(tempFolder(t), 'a home $x')
  homes.push(home)
  mkdirSync(home)
  const data = join(home, 'data')
  const pid = () => { try { return Number(readFileSync(join(home, 'service.pid'), 'utf8')) } catch { return 0 } }
  const more = { HOME: home, XDG_CONFIG_HOME: '', PATH: `${SYSTEM}:${FAKE_CLAUDE}:${dirname(process.execPath)}:/usr/bin:/bin` }
  const run = async (args: string, { also = {}, ...options }: { terminal?: boolean; input?: string; at?: string; also?: Record<string, string> } = {}) => {
    const one = cli(t, data, args, { more: { ...more, ...settings, ...also }, at, ...options })
    if (options.input) await one.sees(/\(yes\/no\)/)
    return { code: await one.ended, said: one.output() }
  }
  return { home, data, pid, run, log: () => readFileSync(join(home, 'service.log'), 'utf8') }
}

/** A copy that comes from git, with a source where new versions appear. */
function fromGit(t: TestContext) {
  const place = tempFolder(t)
  const [source, copy] = [join(place, 'source'), join(place, 'copy')]
  for (const name of ['home-base', 'package.json', 'package-lock.json', '.gitignore', 'src', 'web', 'setup']) cpSync(join(root, name), join(source, name), { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@localhost', ...args], { cwd: source, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'one')
  git('clone', '-q', source, copy)
  cpSync(join(root, 'node_modules/.package-lock.json'), join(copy, 'node_modules/.package-lock.json'), { recursive: true })
  for (const name of readdirSync(join(root, 'node_modules'))) if (!name.startsWith('.')) symlinkSync(join(root, 'node_modules', name), join(copy, 'node_modules', name))
  const at = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: copy, encoding: 'utf8' }).trim()
  const change = (file: string, from: string | RegExp, to: string) => writeFileSync(join(source, file), readFileSync(join(source, file), 'utf8').replace(from, to))
  const publish = (version: string, { packages = false } = {}) => {
    change('package.json', /"version": "[^"]+"/, `"version": "${version}"`)
    if (packages) change('package-lock.json', /("node_modules\/ws": \{\s+"version": )"[^"]+"/, `$1"${version}"`)
    git('commit', '-qam', version)
    return git('rev-parse', 'HEAD')
  }
  const inUse = () => JSON.parse(readFileSync(join(copy, 'node_modules/.package-lock.json'), 'utf8')).packages['node_modules/ws'].version as string
  return { source, copy, git, at, change, publish, inUse, command: join(copy, 'home-base') }
}
/** Stands in for npm: "downloads" what the list asks for, unless `npm-does` says otherwise. */
function fakeNpm(home: string, does = '') {
  const folder = join(home, 'npm')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'npm'), `#!/bin/sh
echo x >> '${home}/npm.log'; ${does}
mkdir node_modules && ln -s '${root}'node_modules/* node_modules/ && cp package-lock.json node_modules/.package-lock.json
`)
  chmodSync(join(folder, 'npm'), 0o755)
  return folder
}

describe('installing', { concurrency: 8 }, () => {
test('one command, no questions: it runs as a service, and doing it again keeps everything', async (t) => {
  const { home, run, pid, log } = computer(t)
  const before0 = await run('health')
  assert.equal(before0.code, 1)
  assert.match(before0.said, /^Home base is not running\.\n[^]*to do  Service: [^\n]*:\n {9}\S+home-base install\n[^]*ok     Claude Code: 2\.1\.358, signed in\n$/)
  const first = await run('install')
  assert.equal(first.code, 0, first.said)
  // Only inside Windows, where it stops by itself.
  const window = /microsoft/i.test(release()) ? 'Windows stops it soon after you close the last window[^\\n]*\\n' : ''
  assert.match(first.said, new RegExp(`running at http://localhost:\\d+\\n${window}\\nTo set up a passkey, run this: \\./home-base link\\n$`))
  assert.equal(secretOf(first.said), undefined, 'nobody watches, so no link')
  assert.match((await run('health')).said, /^Home base \d+\.\d+\.\d+ is running at http:\/\/localhost/)
  assert.match(readFileSync(join(home, 'systemctl.log'), 'utf8'), /--user enable home-base\.service\n--user restart home-base\.service/)

  const link = secretOf((await run('link')).said)!
  const before = pid()
  assert.equal((await run('install')).code, 0)
  assert.notEqual(pid(), before, 'started again')
  const { said } = await run('health')
  const { origin } = new URL(/http\S+/.exec(said)![0])
  const answer = await fetch(`${origin}/api/setup/check`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ link }) })
  assert.deepEqual(await answer.json(), { works: true }, 'a start does not silently replace a link that was given out')
  assert.doesNotMatch(log(), /setup=|[█▀▄]/)
  // Nor when the service has a terminal, as some containers give it.
  assert.equal((await run('address off')).code, 0)
  process.kill(pid(), 'SIGTERM')
  const service = cli(t, join(home, 'other'), 'start', { terminal: true })
  await service.sees(/run this: \.\/home-base link/)
  assert.doesNotMatch(service.output(), /setup=|[█▀▄]/)
})

test('an address that the server manages: one line, nothing to do about it, until there is another address', async (t) => {
  const { home, run, data } = computer(t)
  assert.match((await run('install --managed')).said, /--managed is about an address/)
  writeFileSync(join(home, 'no-linger'), '')
  const ADVICE = /caddy|web server|nginx|does not lead here/i
  const sees = async (command: string, name: string) => {
    const { code, said } = await run(command)
    assert.deepEqual([code, said.split(`https://${name}, managed by the server. If it does not work, ask whoever runs that server`).length], [0, 2], said)
    assert.doesNotMatch(said, ADVICE)
    // What else is to do is still said.
    assert.match(said, /sudo loginctl enable-linger/)
  }
  await sees('install --managed https://one.invalid', 'one.invalid')
  await run('claude off')
  for (const command of ['install', 'health', 'install https://one.invalid --managed']) await sees(command, 'one.invalid')
  assert.match((await run('claude')).said, /page is off/, 'a choice stays')
  await sees('install --managed https://two.invalid', 'two.invalid')
  const refused = await run('install --managed off')
  assert.equal(refused.code, 1)
  assert.match(refused.said, /--managed is about an address/)
  await sees('health', 'two.invalid')
  const { said } = await run('address')
  assert.match(said, /two\.invalid\n[^]*managed by the server/)
  assert.doesNotMatch(said, ADVICE)
  assert.match((await run('install https://three.invalid')).said, /three\.invalid does not lead here yet/)
  await sees('install --managed', 'three.invalid')
  // As a version that does not know this leaves it: another address, and the note still there.
  const store = new Store(data)
  store.setNote('setting:address', 'https://four.invalid')
  store.close()
  assert.match((await run('install')).said, /four\.invalid does not lead here yet/)
  await run('install --managed')
  await run('address off')
  assert.match((await run('install https://four.invalid')).said, /four\.invalid does not lead here yet/)
})

test('at an address: the Claude page is on, and what is left is one command', async (t) => {
  const { home, run, data } = computer(t)
  writeFileSync(join(home, 'no-linger'), '')
  const { code, said } = await run('install https://home.invalid')
  assert.equal(code, 0, said)
  assert.match(said, /running at https:\/\/home\.invalid\n/)
  assert.match(said, /1\. To have it start by itself after a reboot[^]*sudo loginctl enable-linger \w+\n  2\. https:\/\/home\.invalid does not lead here yet/)
  assert.match(said, /can do whatever your account can do/)
  assert.ok(existsSync(join(data, 'proxy/web.sock')))
  assert.equal((await run('health')).code, 0)
  assert.match((await run('claude off')).said, /page is off/)
  await run('install https://home.invalid')
  assert.match((await run('claude')).said, /page is off/, 'a choice stays')
  assert.match((await run('link')).said, /https:\/\/home\.invalid\/#setup=/)
})

test('what cannot be done is said', async (t) => {
  const { home, run } = computer(t)
  writeFileSync(join(home, 'no-systemd'), '')
  const none = await run('install')
  assert.equal(none.code, 1)
  assert.match(none.said, /no service manager \(systemd\)[^]*No medium found[^]*Start it yourself/)
  assert.match((await run('install http://home.example.org')).said, /must start with https/)
  assert.match((await run('update now')).said, /Usage/)
})

test('update: warns, does not ask when told so, and goes back when the new one does not work', async (t) => {
  const { source, copy, git, at, publish, command } = fromGit(t)
  const { run, pid, log } = computer(t, { at: command })
  assert.equal((await run('install')).code, 0)
  assert.match((await run('update')).said, /newest version already/)

  const one = git('rev-parse', 'HEAD')
  const two = publish('7.7.7')
  const before = pid()
  // Something of the person stands in the way: it is not lost, and home base is not stopped for it.
  const [mine, theirs] = [join(copy, 'package.json'), readFileSync(join(copy, 'package.json'), 'utf8')]
  writeFileSync(mine, `${theirs}\n`)
  assert.match((await run('update --yes')).said, /Not updated\. git says:/)
  assert.deepEqual([readFileSync(mine, 'utf8'), at(), pid()], [`${theirs}\n`, one, before])
  writeFileSync(mine, theirs)
  const unasked = await run('update')
  assert.deepEqual([unasked.code, at(), pid()], [1, one, before])
  assert.match(unasked.said, /What Claude is doing now is cut off[^]*update --yes/)
  assert.equal((await run('update', { terminal: true, input: 'no\r' })).code, 1)
  assert.equal(at(), one)
  const updated = await run('update', { terminal: true, input: 'yes\r' })
  assert.equal(updated.code, 0, updated.said)
  assert.equal(at(), two)
  assert.match((await run('health')).said, /7\.7\.7/)

  appendFileSync(join(source, 'src/app.ts'), '\nthrow new Error("does not start")\n')
  git('commit', '-qam', 'three')
  const broken = await run('update --yes')
  assert.equal(broken.code, 1)
  assert.match(broken.said, /The one from before is back and running/)
  assert.equal(at(), two)
  assert.equal((await run('health')).code, 0, log())
})
test('update: a failed download changes nothing, and a new version that does not start gives the old packages back', async (t) => {
  const { copy, at, publish, inUse, command, source, git } = fromGit(t)
  const { home, run, pid } = computer(t, { at: command })
  const PATH = `${SYSTEM}:${FAKE_CLAUDE}:${dirname(process.execPath)}:/usr/bin:/bin`
  const npm = (does?: string) => ({ also: { PATH: `${fakeNpm(home, does)}:${PATH}` } })
  assert.equal((await run('install')).code, 0)
  const [one, ws, before] = [at(), inUse(), pid()]
  const two = publish('7.7.7', { packages: true })
  const failed = await run('update --yes', npm('mkdir node_modules; exit 1'))
  assert.equal(failed.code, 1)
  assert.match(failed.said, /could not be downloaded[^]*Not updated\. Nothing was changed\.\n$/)
  assert.deepEqual([at(), inUse(), pid()], [one, ws, before], 'still the same one, with its packages')
  assert.ok(!existsSync(join(copy, '.next')))
  assert.equal((await run('update --yes', npm())).code, 0)
  assert.deepEqual([at(), inUse()], [two, '7.7.7'])
  assert.ok(!existsSync(join(copy, '.next')), 'nothing left behind')

  appendFileSync(join(source, 'src/app.ts'), '\nthrow new Error("does not start")\n')
  git('add', '-A')
  publish('8.8.8', { packages: true })
  rmSync(join(home, 'npm.log'))
  const broken = await run('update --yes', npm())
  assert.match(broken.said, /The one from before is back and running/)
  assert.deepEqual([at(), inUse()], [two, '7.7.7'])
  assert.equal(readFileSync(join(home, 'npm.log'), 'utf8'), 'x\n', 'the old packages were still there')
  assert.match((await run('health')).said, /^Home base 7\.7\.7 is running at \S+\n/)
})

test('update cut off halfway: health says what really runs, and the next update goes on', async (t) => {
  const { copy, at, publish, change, command } = fromGit(t)
  const { run, pid } = computer(t, { at: command })
  assert.equal((await run('install')).code, 0)
  const [one, before] = [at(), pid()]
  const two = publish('7.7.7')
  // The new files are there, and then the terminal was closed.
  execFileSync('git', ['pull', '-q', '--ff-only'], { cwd: copy })
  assert.match((await run('health')).said, /^Home base (?!7\.7\.7)\S+ is running at \S+ Another version is here but not started: \.\/home-base install\n/)
  const next = await run('update --yes')
  assert.equal(next.code, 0, next.said)
  assert.match(next.said, new RegExp(`Updated from ${one.slice(0, 7)} to ${two.slice(0, 7)}`))
  assert.notEqual(pid(), before)
  assert.match((await run('health')).said, /^Home base 7\.7\.7 is running at \S+\n/)

  // The same, with one that does not start: back to the one that really ran.
  change('src/commands.ts', '  const umask', '  if (command === "install") throw new Error("does not start")\n  const umask')
  publish('8.8.8')
  execFileSync('git', ['pull', '-q', '--ff-only'], { cwd: copy })
  assert.match((await run('update --yes')).said, /The one from before is back and running/)
  assert.equal(at(), two)
})

test('update goes on when the connection to the terminal is lost', async (t) => {
  const { publish, inUse, command } = fromGit(t)
  const { home, data, run } = computer(t, { at: command })
  assert.equal((await run('install')).code, 0)
  publish('7.7.7', { packages: true })
  const PATH = `${fakeNpm(home, 'sleep 1')}:${SYSTEM}:${FAKE_CLAUDE}:${dirname(process.execPath)}:/usr/bin:/bin`
  const terminal = cli(t, data, 'update --yes', { terminal: true, at: command, more: { HOME: home, XDG_CONFIG_HOME: '', PATH } })
  await terminal.sees(/Downloading/)
  terminal.child.kill('SIGKILL')
  await until(async () => /^Home base 7\.7\.7 is running/.test((await run('health')).said), 'the new one runs', 15_000)
  assert.equal(inUse(), '7.7.7')
})

test('an empty machine gets Claude Code and the chat with one command; what cannot be had is said and stops nothing', async (t) => {
  const { home, run, data } = computer(t)
  const bin = join(home, 'bin')
  mkdirSync(bin)
  const put = (name: string, text: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  // Stands in for Anthropic's installer.
  put('curl', `[ ! -e '${home}/offline' ] || exit 6; case "$*" in *claude.ai/install.sh) echo '#!/bin/bash'; echo 'mkdir -p ~/.local/bin; ln -s "${FAKE_CLAUDE}/claude" ~/.local/bin/claude';; *) exit 22;; esac`)
  put('wget', 'exit 4')
  put('apt-get', 'exit 100')
  const { PATH: all, ...env } = soundPrograms(bin)
  // Not the real Claude Code of whoever runs the tests.
  const sound = all!.split(':').filter((folder) => !existsSync(join(folder, 'claude'))).join(':')
  const bare = { PATH: `${bin}:${SYSTEM}:${dirname(process.execPath)}:/usr/bin:/bin` }
  writeFileSync(join(home, 'offline'), '')
  const without = await run('install --chat', { also: bare })
  assert.equal(without.code, 0, without.said)
  assert.match(without.said, /^This gets, for your account only and without sudo:\n  - Claude Code[^]*  - the sound programs[^]*could not be installed[^]*sound programs could not be downloaded[^]*Still to do:\n  1\. It is not here:\n     \S+home-base install\n  2\. The sound programs are not here/)
  rmSync(join(home, 'offline'))

  const { code, said } = await run('install', { also: { ...env, PATH: `${bin}:${SYSTEM}:${sound}` } })
  assert.equal(code, 0, said)
  assert.doesNotMatch(said, /Still to do|sound programs/)
  assert.ok(existsSync(join(home, '.local/bin/claude')))
  const health = (await run('health', { also: { ...env, PATH: `${bin}:${SYSTEM}:${sound}` } })).said
  assert.match(health, /ok {5}Claude Code: 2\.1\.358, signed in\n  ok {5}Chat: on\n  ok {5}Dictating: the sound programs work\n  ok {5}Calling: uses the same sound programs\n$/)
  assert.doesNotMatch(readFileSync(join(home, 'service.log'), 'utf8'), /failed/)
  assert.ok(!existsSync(join(data, 'before-update')))
})

test('an update keeps a copy of the data, also of the key that nobody may read, and puts it back when the new version does not work', async (t) => {
  const { source, git, publish, command } = fromGit(t)
  const { PATH: sound, ...env } = soundPrograms(FAKE_CLAUDE)
  const { data, run } = computer(t, { at: command, settings: { ...env, PATH: `${SYSTEM}:${sound}` } })
  assert.equal((await run('install --chat')).code, 0)
  const key = () => { chmodSync(join(data, 'handed.key'), 0o600); try { return readFileSync(join(data, 'handed.key'), 'hex') } finally { chmodSync(join(data, 'handed.key'), 0) } }
  const [secret, link] = [key(), secretOf((await run('link')).said)!]
  mkdirSync(join(data, 'files/one/two'), { recursive: true })
  writeFileSync(join(data, 'files/one/two/file'), 'words')
  const note = (value?: string) => {
    const store = new Store(data)
    try { if (value) store.setNote('test', value); return store.note('test') } finally { store.close() }
  }
  note('before')

  publish('7.7.7')
  // A copy that fails leaves nothing, and stops nothing.
  writeFileSync(join(data, 'not.sqlite'), 'no database')
  assert.match((await run('update --yes')).said, /could not be copied[^]*Nothing was changed, and home base runs again/)
  assert.ok(!readdirSync(data).some((name) => name.startsWith('before-update')))
  rmSync(join(data, 'not.sqlite'))
  // Left by a write that was cut off, and nobody may read it.
  writeFileSync(join(data, 'handed.key.new'), 'half', { mode: 0 })
  assert.equal((await run('update --yes')).code, 0)
  const copy = join(data, 'before-update')
  assert.equal(statSync(join(copy, 'handed.key')).mode & 0o777, 0)
  assert.equal(statSync(join(copy, 'files/one/two/file')).ino, statSync(join(data, 'files/one/two/file')).ino, 'takes no room')
  assert.deepEqual(readdirSync(copy).sort(), ['chat.sqlite', 'files', 'handed.key', 'home-base.sqlite'])

  const DAY = 24 * 60 * 60_000
  dropOldCopy(data, Date.now() + 6 * DAY)
  assert.ok(existsSync(copy))
  dropOldCopy(data, Date.now() + 8 * DAY)
  assert.ok(!existsSync(copy))

  // This one changes the data before it turns out not to work.
  const file = join(source, 'src/commands.ts')
  writeFileSync(file, readFileSync(file, 'utf8').replace("    dropOldCopy(folder)\n", "    store.setNote('test', 'after'); store.db.exec('PRAGMA user_version = 2'); process.exit(1)\n"))
  git('commit', '-qam', 'three')
  const broken = await run('update --yes')
  assert.match(broken.said, /The one from before is back and running/, broken.said)
  assert.equal(note(), 'before')
  assert.equal(key(), secret)
  assert.equal(readFileSync(join(data, 'files/one/two/file'), 'utf8'), 'words')
  const { origin } = new URL(/http\S+/.exec((await run('health')).said)![0])
  const answer = await fetch(`${origin}/api/setup/check`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ link }) })
  assert.deepEqual(await answer.json(), { works: true })
})

test('the computer goes off halfway through an update that does not work: at the next start all of the version from before is back', async (t) => {
  const { source, copy, git, at, publish, command } = fromGit(t)
  const { home, data, run } = computer(t, { at: command })
  assert.equal((await run('install')).code, 0)
  const one = at()
  const note = (value?: string) => {
    const store = new Store(data)
    try { if (value) store.setNote('test', value); return store.note('test') } finally { store.close() }
  }
  note('before')
  mkdirSync(join(data, 'files/one'), { recursive: true })
  writeFileSync(join(data, 'files/one/file'), 'words')
  // It damages the data and then never answers. There is a file more, and one less.
  const file = join(source, 'src/commands.ts')
  writeFileSync(file, readFileSync(file, 'utf8').replace('    dropOldCopy(folder)\n', "    store.db.exec('PRAGMA user_version = 99'); (await import('node:fs')).writeFileSync(folder + '/damaged', ''); process.exit(1)\n"))
  writeFileSync(join(source, 'src/added.ts'), '')
  git('rm', '-q', 'setup/caddy.sh')
  git('add', '-A')
  publish('7.7.7')
  const off = async () => {
    const update = cli(t, data, 'update --yes', { at: command, more: { HOME: home, XDG_CONFIG_HOME: '', PATH: `${SYSTEM}:${FAKE_CLAUDE}:${dirname(process.execPath)}:/usr/bin:/bin` } })
    await until(() => existsSync(join(data, 'damaged')), 'the new version has done its damage', 20_000)
    await endAll(home)
    await update.ended
    rmSync(join(data, 'damaged'))
    assert.notEqual(at(), one)
  }
  const isBack = async () => {
    assert.equal(at(), one)
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: copy, encoding: 'utf8' }), '')
    assert.ok(existsSync(join(copy, 'setup/caddy.sh')) && !existsSync(join(copy, 'src/added.ts')))
    assert.equal(readFileSync(join(data, 'files/one/file'), 'utf8'), 'words')
    assert.ok(!readdirSync(data).some((name) => name.startsWith('before-update')))
    const health = await run('health')
    assert.equal(health.code, 0, health.said)
    assert.equal(note(), 'before')
  }

  await off()
  const told = await run('health')
  assert.equal(told.code, 1)
  assert.match(told.said, /cut off[^]*\.\/home-base install/)
  // As after a reboot: only the service starts.
  // Another command looks at the same moment, and holds what an update holds. That is no update that still goes on.
  const looks = takeLock(join(copy, '.lock/update'))!
  setTimeout(() => looks.release(), 400)
  execFileSync(join(SYSTEM, 'systemctl'), ['--user', 'restart', 'home-base.service'], { env: { ...process.env, HOME: home, HOME_BASE_TEST_PID: String(process.pid) } })
  let said = ''
  await until(async () => { const now = await run('health'); said = now.said; return now.code === 0 }, 'it runs again', 20_000)
    .catch((error) => { throw new Error(`${error.message}\nhealth: ${said}\nservice: ${readFileSync(join(home, 'service.log'), 'utf8').slice(-3000)}`) })
  await isBack()

  // Off once more on the way back: git was busy, and of the data one part is back, one is between.
  await off()
  rmSync(join(data, 'home-base.sqlite'))
  cpSync(join(data, 'before-update/home-base.sqlite'), join(data, 'home-base.sqlite'))
  rmSync(join(data, 'before-update/home-base.sqlite'))
  for (const more of ['-wal', '-shm']) rmSync(join(data, `home-base.sqlite${more}`), { force: true })
  rmSync(join(data, 'files'), { recursive: true })
  mkdirSync(join(data, 'before-update.aside'))
  const again = await run('install')
  assert.equal(again.code, 0, again.said)
  assert.match(again.said, /The version from before is back, with its data/)
  await isBack()

  // What a git can leave when it is cut off itself, on a branch of any name.
  execFileSync('git', ['branch', '-qm', 'my/own'], { cwd: copy })
  for (const left of [{ 'index.lock': '', 'HEAD.lock': '', 'refs/heads/my/own.lock': '' }, { index: '' }, { index: '\0'.repeat(500) }]) {
    for (const [name, text] of Object.entries(left)) writeFileSync(join(copy, '.git', name), text)
    writeFileSync(join(copy, 'src/added.ts'), 'half')
    writeFileSync(join(copy, '.lock/update.json'), JSON.stringify({ from: one, to: git('rev-parse', 'HEAD'), data }))
    const after = await run('install')
    assert.equal(after.code, 0, after.said)
    await isBack()
  }

  // Started with nohup it puts the version from before back and begins again, and still goes on when the terminal closes.
  await endAll(home)
  writeFileSync(join(copy, '.lock/update.json'), JSON.stringify({ from: one, to: git('rev-parse', 'HEAD'), data }))
  const kept = cli(t, data, `${command} start`, { at: 'nohup', more: { HOME: home, XDG_CONFIG_HOME: '' } })
  await kept.sees(/The version from before is back[^]*is running at/)
  kept.child.kill('SIGHUP')
  // Nothing should happen, and that can only be seen by giving it some time.
  assert.equal(await Promise.race([kept.ended, new Promise((done) => setTimeout(done, 500, 'goes on'))]), 'goes on')
  kept.child.kill('SIGTERM')
  assert.equal(await kept.ended, 0)

  // Once the new version runs there is no way back, also when its update is gone: what the person did since would get lost.
  const lock = takeLock(join(copy, '.lock/update'))!
  try {
    writeFileSync(join(copy, '.lock/update.json'), JSON.stringify({ from: one, to: one, data }))
    assert.equal((await run('install')).code, 0)
    assert.ok(!existsSync(join(copy, '.lock/update.json')))
  } finally { lock.release() }
})

test('update: a newer Node.js of its own comes along, and goes when the new version does not work with it', async (t) => {
  const { copy, command, publish, at } = fromGit(t)
  const { home, run } = computer(t, { at: command })
  const node = (folder: string, version: string, more = '') => {
    mkdirSync(join(folder, 'bin'), { recursive: true })
    writeFileSync(join(folder, 'bin/node'), `#!/bin/sh\n[ "$1" != -v ] || { echo ${version}; exit; }\n${more}\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 })
  }
  const old = join(home, 'old')
  node(old, 'v18.0.0')
  writeFileSync(join(old, 'bin/node'), '#!/bin/sh\nexit 1\n')
  node(join(copy, '.node'), 'v24.98.0')
  const offer = (version: string, more?: string) => {
    const name = `node-${version}-linux-x64`
    node(join(home, name), version, more)
    execFileSync('tar', ['-czf', `${name}.tar.gz`, name], { cwd: home })
    writeFileSync(join(home, 'sums'), execFileSync('sha256sum', [`${name}.tar.gz`], { cwd: home }))
    writeFileSync(join(old, 'bin/curl'), `#!/bin/sh\ncase "$4" in *SHASUMS*) cp '${home}/sums' "$3";; *) cp '${home}/${name}.tar.gz' "$3";; esac\n`, { mode: 0o755 })
  }
  writeFileSync(join(old, 'bin/uname'), '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo x86_64\n', { mode: 0o755 })
  const also = { PATH: `${join(old, 'bin')}:${SYSTEM}:${FAKE_CLAUDE}:/usr/bin:/bin` }
  const version = () => execFileSync(join(copy, '.node/bin/node'), ['-v'], { encoding: 'utf8' }).trim()
  assert.equal((await run('install', { also })).code, 0)
  offer('v24.99.0')
  // Nothing else is new.
  const updated = await run('update --yes', { also })
  assert.match(updated.said, /Getting Node\.js v24\.99\.0[^]*Updated\.\n$/)
  assert.equal(version(), 'v24.99.0')
  assert.match((await run('update --yes', { also })).said, /^This is the newest version already\.\n$/)

  const before = at()
  publish('7.7.7')
  offer('v24.100.0', 'case "$2" in install) exit 1;; esac')
  assert.match((await run('update --yes', { also })).said, /The one from before is back and running/)
  assert.deepEqual([version(), at()], ['v24.99.0', before])
  for (const name of ['.node.old', '.node.next', '.node.new']) assert.ok(!existsSync(join(copy, name)), name)
})

test('later commands are about the home base that was installed', async (t) => {
  const settings = { HOME_BASE_DATA: '', HOME_BASE_PORT: '' }
  // Chosen by hand once, or by a setting of this shell that the service does not have.
  for (const [name, folder] of [['HOME_BASE_DATA', 'my "own" 50% \\data'], ['XDG_DATA_HOME', 'xdg/home-base']] as const) {
    const { home, run } = computer(t, { settings })
    const chosen = { [name]: join(home, name === 'XDG_DATA_HOME' ? 'xdg' : folder), HOME_BASE_PORT: '0' }
    const first = await run('install', { also: chosen })
    assert.equal(first.code, 0, first.said)
    assert.equal((await run('health')).code, 0, name)
    assert.equal((await run('install')).code, 0)
    assert.equal((await run('health')).code, 0)
    assert.ok(existsSync(join(home, folder, 'home-base.sqlite')))
    assert.ok(!existsSync(join(home, '.local/share/home-base')), 'no second one')
  }
})

test('two under one account: each has its own names, and nothing done to the one for testing reaches the other', async (t) => {
  const bin = tempFolder(t)
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$1 $DISABLE_UPDATES" >> '${bin}/log'\nexec '${FAKE_CLAUDE}/claude' "$@"\n`, { mode: 0o755 })
  const { home, run } = computer(t, { settings: { HOME_BASE_DATA: '', PATH: `${SYSTEM}:${bin}:${dirname(process.execPath)}:/usr/bin:/bin` } })
  const { copy, publish, at, command } = fromGit(t)
  const own = (name: string) => readFileSync(join(home, '.config/systemd/user', name), 'utf8')
  const page = async (said: string) => await (await fetch(/http:\/\/localhost:\d+/.exec(said)![0])).text()

  assert.equal((await run('claude on')).code, 0)
  const live = await run('install')
  assert.equal(live.code, 0, live.said)
  // The names that every home base has had: at its next update the one that is there has to find itself again.
  assert.deepEqual(readdirSync(join(home, '.config/systemd/user')), ['home-base.service'])
  assert.deepEqual(readdirSync(join(home, '.local/share')), ['home-base'])
  assert.match(own('home-base.service'), /^\[Unit\]\nDescription=Home base\n/)
  assert.match(await page(live.said), /<title>Home base<\/title>[^]*<body>\n  <p id="local-only"/)
  const [unit, pid] = [own('home-base.service'), readFileSync(join(home, 'service.pid'), 'utf8')]

  writeFileSync(join(copy, '.place'), 'test\n')
  assert.equal((await run('claude on', { at: command })).code, 0)
  const second = await run('install', { at: command })
  assert.equal(second.code, 0, second.said)
  assert.match(await page(second.said), /<title>TEST - Home base<\/title>[^]*<body>\n  <p id="place">TEST<\/p>/)
  assert.match(own('home-base-test.service'), /Description=Home base \(test\)\n/)
  assert.deepEqual(readdirSync(join(home, '.local/share')).sort(), ['home-base', 'home-base-test'])
  const version = publish('9.0.0')
  const update = await run('update --yes', { at: command })
  assert.equal(update.code, 0, update.said)
  assert.equal(at(), version)
  assert.doesNotMatch(readFileSync(join(bin, 'log'), 'utf8'), /^(update|install)/m, 'the shared Claude Code stays as it is')
  assert.match((await run('health', { at: command })).said, /^Home base 9\.0\.0 is running/)

  // Without its word it does not take over from the first, unless told to.
  rmSync(join(copy, '.place'))
  for (const what of ['install', 'install --chat https://home.example.org', 'update --yes']) {
    const refused = await run(what, { at: command })
    assert.equal(refused.code, 1, what)
    assert.match(refused.said, /belongs to the home base in .*Nothing was changed[^]*install --move/)
  }
  writeFileSync(join(copy, '.place'), 'test\n')
  assert.equal(own('home-base.service'), unit)
  assert.equal(readFileSync(join(home, 'service.pid'), 'utf8'), pid, 'never restarted')
  assert.match(await page(live.said), /<title>Home base</)
  const names = (from: string) => execFileSync(process.execPath, ['-e', `
    const [{ OwnFolders }, { claudeEnv }] = await Promise.all(['own-folders', 'claude'].map((name) => import(${JSON.stringify(join(from, 'src'))} + '/' + name + '.ts')))
    console.log(new OwnFolders({ folder: '/data' }, { HOME: '/me' }).workspace, claudeEnv({}).DISABLE_UPDATES)`], { encoding: 'utf8' })
  assert.equal(names(root), '/me/claude-workspace undefined\n')
  assert.equal(names(copy), '/me/claude-workspace-test 1\n')

  writeFileSync(join(copy, '.place'), '../x')
  assert.match((await run('health', { at: command })).said, /One word of small letters and digits/)
})

test('a release: first in the test place, then exactly that commit in production, only when it passed, and back when it does not run', async (t) => {
  const { home } = computer(t)
  const { source, git, publish } = fromGit(t)
  cpSync(join(root, 'scripts'), join(source, 'scripts'), { recursive: true })
  // The copy has a history of its own, which begins with a version that knows .place.
  const start = git('rev-parse', 'HEAD')
  writeFileSync(join(source, 'scripts/to-test.sh'), readFileSync(join(source, 'scripts/to-test.sh'), 'utf8').replace('e025fcf', start))
  git('add', '-A')
  git('commit', '-qm', 'two')
  const first = git('rev-parse', 'HEAD')
  // The server: this home folder, with its own profile, reached by something that stands in for ssh.
  const bin = tempFolder(t)
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\ncd '${home}' && exec env -i HOME='${home}' PATH=/usr/bin:/bin sh -c "$*"\n`, { mode: 0o755 })
  // Any free port, said by the program itself: with a setting in the surroundings the test place is refused.
  const programs = fakeNpm(home)
  writeFileSync(join(programs, 'node'), `#!/bin/sh\nHOME_BASE_PORT=0 exec '${process.execPath}' "$@"\n`, { mode: 0o755 })
  writeFileSync(join(home, '.profile'), `export PATH='${SYSTEM}:${programs}:${FAKE_CLAUDE}:${dirname(process.execPath)}:/usr/bin:/bin'\n`)
  // Not waited for in one go: the tests beside this one have to go on.
  const call = (file: string, ...args: string[]) => new Promise<{ code: number | string | null; said: string }>((done) => {
    execFile(file, args, { timeout: 60_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }, (error, out, wrong) => done({ code: error ? error.code ?? null : 0, said: `${out}${wrong}` }))
  })
  const run = (script: string, ...args: string[]) => call('sh', join(source, 'scripts', script), 'me@server', ...args)
  const at = (folder: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: join(home, folder), encoding: 'utf8' }).trim()
  const passed = (commit: string) => git('update-ref', `refs/passed/${commit}`, commit)

  const made = await run('to-test.sh', first)
  assert.equal(made.code, 0, made.said)
  assert.equal(readFileSync(join(home, 'home-base-test/.place'), 'utf8'), 'test\n')
  assert.match(made.said, /ok {5}Service/)
  // Production is there already, from elsewhere, and is on some branch of its own.
  execFileSync('git', ['clone', '-q', '-b', 'main', source, join(home, 'home-base')], { stdio: 'ignore' })
  assert.equal((await call('ssh', 'me@server', 'sh -lc "home-base/home-base install"')).code, 0)
  const pid = () => readFileSync(join(home, 'service.pid'), 'utf8')
  const before = pid()

  const second = publish('9.0.0')
  assert.match((await run('to-live.sh', second)).said, /Nothing was changed\. The release test did not pass/)
  passed(second)
  assert.match((await run('to-live.sh', second)).said, /Nothing was changed\. The test place does not have this commit/)
  const tried = await run('to-test.sh', second)
  assert.equal(tried.code, 0, tried.said)
  assert.deepEqual([at('home-base-test'), at('home-base'), pid()], [second, first, before], 'production is as it was')
  const live = await run('to-live.sh', second)
  assert.equal(live.code, 0, live.said)
  assert.match(live.said, /Home base 9\.0\.0 is running/)
  assert.equal(at('home-base'), second)

  // Without its word, or from before that was known, it would be the ordinary one: refused before anything is touched.
  const other = git('commit-tree', '-m', 'from before', `${start}^{tree}`)
  assert.match((await run('to-test.sh', other)).said, /Nothing was changed\. This version does not know \.place/)
  rmSync(join(home, 'home-base-test/.place'))
  assert.match((await run('to-test.sh', second)).said, /Nothing was changed\. The test place is not safe/)
  assert.deepEqual([at('home-base'), at('home-base-test')], [second, second])
  writeFileSync(join(home, 'home-base-test/.place'), 'test\n')

  // One that runs in the test place and not in production.
  writeFileSync(join(source, 'src/commands.ts'), `import { place } from './packages.ts'\nif (place === null) throw new Error('broken here')\n${readFileSync(join(source, 'src/commands.ts'), 'utf8')}`)
  const third = publish('10.0.0')
  passed(third)
  assert.equal((await run('to-test.sh', third)).code, 0)
  const back = await run('to-live.sh', third)
  assert.notEqual(back.code, 0)
  assert.match(back.said, /The one from before is back and running/)
  assert.equal(at('home-base'), second)
})

test('a Node.js without npm is named as the trouble', async (t) => {
  const { copy, command } = fromGit(t)
  rmSync(join(copy, 'node_modules'), { recursive: true })
  const { home, run } = computer(t, { at: command })
  const bin = join(home, 'bin')
  mkdirSync(bin)
  for (const name of ['sh', 'dirname', 'uname', 'id', 'git', 'setpriv']) symlinkSync(execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(), join(bin, name))
  symlinkSync(process.execPath, join(bin, 'node'))
  const { code, said } = await run('health', { also: { PATH: bin } })
  assert.equal(code, 1)
  assert.match(said, /a Node\.js here without npm/)
  assert.doesNotMatch(said, /internet, and room/)
})

test('on another system it says that it runs on Linux, and makes nothing', async (t) => {
  const { home, run } = computer(t)
  const bin = join(home, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n')
  chmodSync(join(bin, 'uname'), 0o755)
  const { code, said } = await run('install', { also: { PATH: `${bin}:/usr/bin:/bin` } })
  assert.equal(code, 1)
  assert.equal(said, 'Home base runs on Linux, or on Windows inside WSL, and not on this system.\n')
  assert.deepEqual(readdirSync(home), ['bin'])
})

test('two at the same time: one gets the packages and Node.js, the other waits; a broken download leaves nothing', async (t) => {
  const { copy, command } = fromGit(t)
  rmSync(join(copy, 'node_modules'), { recursive: true })
  const { home, run } = computer(t, { at: command })
  const PATH = `${fakeNpm(home, 'sleep 0.5')}:${dirname(process.execPath)}:/usr/bin:/bin`
  const both = await Promise.all([run('health', { also: { PATH } }), run('health', { also: { PATH } })])
  for (const { said } of both) assert.match(said, /Home base is not running\.\n/)
  assert.equal(readFileSync(join(home, 'npm.log'), 'utf8'), 'x\n')

  // A node that is too old, and a stand-in for nodejs.org.
  const bin = join(home, 'old')
  const pack = join(home, 'node-v24.99.0-linux-x64')
  for (const folder of [bin, join(pack, 'bin')]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 1\n')
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo x86_64\n')
  writeFileSync(join(pack, 'bin/node'), `#!/bin/sh\n[ "$1" != -v ] || { echo v24.99.0; exit; }\nexec '${process.execPath}' "$@"\n`)
  writeFileSync(join(bin, 'curl'), `#!/bin/sh
case "$*" in *SHASUMS*) cat '${home}/sums' > "$3";; *) echo x >> '${home}/curl.log'; [ ! -e '${home}/cut' ] || { echo half > "$3"; exit 1; }; sleep 0.5; cp '${pack}.tar.gz' "$3";; esac
`)
  for (const file of [join(bin, 'node'), join(bin, 'uname'), join(bin, 'curl'), join(pack, 'bin/node')]) chmodSync(file, 0o755)
  execFileSync('tar', ['-czf', `${pack}.tar.gz`, '-C', home, 'node-v24.99.0-linux-x64'])
  writeFileSync(join(home, 'sums'), execFileSync('sha256sum', ['node-v24.99.0-linux-x64.tar.gz'], { cwd: home }))
  const old = { also: { PATH: `${bin}:/usr/bin:/bin` } }
  writeFileSync(join(home, 'cut'), '')
  assert.match((await run('health', old)).said, /could not get it by itself/)
  assert.ok(!existsSync(join(copy, '.node.new')) && !existsSync(join(copy, '.node')))
  rmSync(join(home, 'cut'))
  rmSync(join(home, 'curl.log'))
  for (const { said } of await Promise.all([run('health', old), run('health', old)])) assert.match(said, /Home base is not running\.\n/)
  assert.equal(readFileSync(join(home, 'curl.log'), 'utf8'), 'x\n', 'fetched once')
  assert.ok(existsSync(join(copy, '.node/bin/node')) && !existsSync(join(copy, '.node.new')) && !existsSync(join(copy, '.node.next')))
})
})
