/** A new Claude Code: is it seen, and is it said what does not work any more? */
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { broken, brokenWords, ClaudeCheck, getClaude, tooOld, updateClaude } from '../src/claude-code.ts'
import { SoundPrograms } from '../src/sound-programs.ts'
import { SoundRoom } from '../src/sound-room.ts'
import { Store } from '../src/store.ts'
import { FAKE_CLAUDE, setUpHome, tempFolder, until } from './helpers.ts'
import { soundPrograms } from './sound-programs.ts'

async function look(t: TestContext) {
  const home = tempFolder(t)
  const store = new Store(join(home, 'data'))
  t.after(() => store.close())
  const env = { ...process.env, ...soundPrograms(FAKE_CLAUDE), HOME: home }
  /** One start of home base, until it has looked. */
  const once = async (version: string, ...knows: string[]) => {
    writeFileSync(join(home, 'claude-version'), version)
    for (const name of knows) writeFileSync(join(home, name), '')
    const before = store.note('claude-check')
    const check = new ClaudeCheck(store, new SoundPrograms(store.folder, env), { env, umask: 0o022 }, () => true)
    check.start()
    try { await until(() => store.note('claude-check') !== before, `a look at ${version}`, 40_000) } finally { await check.close() }
    for (const name of knows) rmSync(join(home, name), { force: true })
  }
  return { home, store, once }
}

// One after another: a look waits until nobody speaks in this process, and other looks count as that too.
describe('a new version of Claude Code', { concurrency: 1 }, () => {
test('works; then only dictating does not: said, with the command to go back, and nothing was sent', async (t) => {
  const { home, store, once } = await look(t)
  await once('2.1.358')
  assert.equal(brokenWords(store), null)
  assert.equal(store.note('sound-worked'), 'yes')
  await once('2.1.400', 'no-voice')
  assert.deepEqual(broken(store), { voice: { says: 'Dictating does not work with Claude Code 2.1.400. Claude cannot write down speech now. It says: Voice mode needs a Claude.ai account. The chat goes on as usual.', back: 'claude install 2.1.358' } })
  await once('2.1.401', 'cuts')
  assert.match(brokenWords(store)!, /^Dictating does not work with Claude Code 2\.1\.401\..*It stops listening by itself\./)
  await once('2.1.402', 'no-chat')
  assert.match(brokenWords(store)!, /^The chat does not work with Claude Code 2\.1\.402\. It says: error: unknown option --input-format\. The terminal is still there\. To go back[^]*claude install 2\.1\.401$/)
  assert.ok(!existsSync(join(home, 'sent')) && !existsSync(join(home, 'says.jsonl')))
  await once('2.1.403')
  assert.equal(brokenWords(store), null)
  await once('2.1.404', 'no-microphone')
  assert.deepEqual(broken(store), { call: { says: 'Calling does not work with Claude Code 2.1.404. Claude cannot call now. It says: No microphone found. Connect one, then run /voice call. The chat goes on as usual.', back: 'claude install 2.1.403' } })
})
test('what never worked is for health, not on the page; and nobody who speaks is disturbed', async (t) => {
  const { home, store, once } = await look(t)
  const room = new SoundRoom(new SoundPrograms(store.folder, { ...process.env, ...soundPrograms(FAKE_CLAUDE), HOME: home }).find()!)
  t.after(() => room.close())
  const looked = once('2.1.358', 'no-voice')
  await until(() => existsSync(join(home, 'starts.jsonl')), 'the chat was looked at', 20_000)
  await new Promise((next) => setTimeout(next, 3000))
  assert.equal(readFileSync(join(home, 'starts.jsonl'), 'utf8').trim().split('\n').length, 1, 'only for the chat')
  room.close()
  await looked
  assert.match(broken(store).voice!.says, /Voice mode needs/)
  assert.equal(brokenWords(store), null)
})
test('the question about our own empty folder is answered, and then it looks', async (t) => {
  const { home, store, once } = await look(t)
  await once('2.1.358', 'asks-trust')
  assert.equal(readFileSync(join(home, 'answers'), 'utf8'), 'trust\n')
  assert.equal(JSON.parse(store.note('claude-check')!).worked.voice, '2.1.358')
})
test('with something in that folder the question is for the person: not answered, and no trouble', async (t) => {
  const { home, store, once } = await look(t)
  mkdirSync(join(store.folder, 'dictation'), { mode: 0o700 })
  writeFileSync(join(store.folder, 'dictation/.mcp.json'), '{}')
  await once('2.1.358', 'asks-trust')
  assert.equal(brokenWords(store), null)
  assert.ok(!existsSync(join(home, 'answers')))
  assert.equal(JSON.parse(store.note('claude-check')!).worked.voice, undefined)
})
test('sound programs that worked and do not any more are fetched again', async (t) => {
  const { store, home } = await look(t)
  let fetched = 0
  class Broken extends SoundPrograms {
    override find = () => null
    override async fetch() { fetched++ }
  }
  const env = { HOME: home, PATH: '' }
  const once = async () => {
    const check = new ClaudeCheck(store, new Broken(store.folder, env), { env, umask: 0o022 }, () => true)
    check.start()
    await new Promise((next) => setTimeout(next, 50))
    await check.close()
  }
  await once()
  assert.equal(fetched, 0, 'not when nobody ever had them')
  store.setNote('sound-worked', 'yes')
  await once()
  assert.equal(fetched, 1)
})
test('updating: one that does not run makes place for the one from before', async (t) => {
  const home = tempFolder(t)
  const env = { HOME: home, PATH: '/usr/bin:/bin' }
  const [versions, link] = [join(home, 'versions'), join(home, '.local/bin/claude')]
  mkdirSync(versions)
  mkdirSync(join(home, '.local/bin'), { recursive: true })
  const put = (version: string, update: string) => {
    writeFileSync(join(versions, version), `#!/bin/sh\ncase $1 in --version) echo "${version} (Claude Code)";; update) ${update};; esac\n`)
    chmodSync(join(versions, version), 0o755)
  }
  put('2.1.1', `ln -sfn '${versions}/2.1.2' '${link}'`)
  symlinkSync(join(versions, '2.1.1'), link)
  writeFileSync(join(versions, '2.1.2'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  assert.match((await updateClaude(env))!, /does not run here, so 2\.1\.1 is back/)
  assert.equal(readlinkSync(link), join(versions, '2.1.1'))
  put('2.1.2', 'echo "Use your package manager"; exit 1')
  assert.equal(await updateClaude(env), 'Claude Code went from 2.1.1 to 2.1.2.')
  assert.match((await updateClaude(env))!, /stays at 2\.1\.2\. It says: Use your package manager/)
  assert.deepEqual(['2.1.294', '2.1.295', '2.2.0', '3.0.0', '1.9.999'].map(tooOld), [true, false, false, false, true])
})
test('an installer that did not arrive whole is not run', (t) => {
  const home = tempFolder(t)
  mkdirSync(join(home, 'bin'))
  for (const name of ['curl', 'wget']) writeFileSync(join(home, 'bin', name), `#!/bin/sh\necho "touch '${home}/ran'"\nexit 18\n`, { mode: 0o755 })
  assert.match(getClaude({ HOME: home, PATH: `${home}/bin:/usr/bin:/bin` })!, /could not be installed/)
  assert.ok(!existsSync(join(home, 'ran')))
})
test('the page is told', async (t) => {
  const { browser } = await setUpHome(t, { notice: () => 'Dictating does not work' })
  assert.equal((await browser.get('/api/me')).body.notice, 'Dictating does not work')
})
})
