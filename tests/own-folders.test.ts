/** Which folders home base says yes for when Claude Code asks whether it may trust them, and to what. */
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test, type TestContext } from 'node:test'
import { chosen, OwnFolders, trustOwn } from '../src/own-folders.ts'
import { Store } from '../src/store.ts'
import { LivePage, setUpHome, tempFolder, until } from './helpers.ts'

function begin(t: TestContext) {
  const place = tempFolder(t)
  const store = new Store(join(place, 'data'))
  t.after(() => store.close())
  return { place, own: new OwnFolders(store, { HOME: place }), again: () => new OwnFolders(store, { HOME: place }) }
}
/** The real one's words, 2.1.358. */
const question = (path: string, yes = false) => `
────────────────────────────────────────
 Trust this folder?

 ${path}

 Files here can run code without
 asking.
 Learn more

 ${yes ? ' ' : '❯'} No, exit
 ${yes ? '❯' : ' '} Yes, I trust this folder

 enter to confirm · esc to cancel
`

describe('folders of our own', { concurrency: 8 }, () => {
test('only what home base made, and only while it is that', (t) => {
  const { place, own, again } = begin(t)
  const { workspace, dictation } = own
  assert.ok(!own.is(workspace) && !own.is(dictation), 'not there')
  own.make(workspace)
  own.make(dictation)
  writeFileSync(join(workspace, 'work'), '')
  own.make(workspace)
  assert.ok(own.is(workspace) && own.is(dictation) && again().is(workspace))
  for (const other of [place, join(workspace, 'sub'), join(place, 'other'), `${workspace}/`, `${place}/./claude-workspace`]) {
    own.make(other)
    assert.ok(!own.is(other), other)
  }
  writeFileSync(join(dictation, '.hidden'), '')
  assert.ok(!own.is(dictation), 'no longer empty')
  for (const folder of [workspace, dictation]) {
    rmSync(join(dictation, '.hidden'), { force: true })
    chmodSync(folder, 0o770)
    assert.ok(!own.is(folder), 'others can write in it')
    chmodSync(folder, 0o700)
    assert.ok(own.is(folder))
    renameSync(folder, `${folder}-moved`)
    symlinkSync(`${folder}-moved`, folder)
    assert.ok(!own.is(folder), 'a link')
  }
  rmSync(workspace)
  mkdirSync(workspace, { mode: 0o700 })
  own.make(workspace)
  assert.ok(!own.is(workspace), 'another in its place')
})
test('a folder that was there before is not ours', (t) => {
  const { own } = begin(t)
  mkdirSync(own.workspace, { mode: 0o700 })
  own.make(own.workspace)
  assert.ok(!own.is(own.workspace))
})
test('only the question about exactly that folder', async (t) => {
  const { own } = begin(t)
  own.make(own.workspace)
  const at = '/home/me/claude-workspace'
  assert.equal(chosen(question(at), at), 'no')
  assert.equal(chosen(question(at, true), at), 'yes')
  assert.equal(chosen(question('│ /home/me/claude-w\n │ orkspace'), at), 'no')
  assert.equal(chosen(question(at).replace('Learn more', 'Learn more: https://code.claude.com/docs/en/permissions'), at), 'no')
  for (const other of [
    question('/home/me'), question(`${at}/sub`), question(`/home/me\n Opened from ${at}`), question('/home… [+9 chars] …rkspace'),
    question(at).replace('this folder?', 'this repository?'),
    question(at).replace('Files here can run code without', 'Allow this server to run without'),
    question(at).replace('❯', ' '), question(at).replace('   Yes', ' ❯ Yes'),
    `${question(at)}more`, `❯ hello\n${question(at)}`, question(at).replace('No, exit', 'No, exit\n   Yes, and all others'),
  ]) {
    assert.equal(chosen(other, at), null, other)
    let wrote = ''
    assert.equal(await trustOwn(own, own.workspace, { shown: async () => other.replaceAll(at, own.workspace), write: (keys) => { wrote += keys }, goesOn: () => true }, 300), 'elsewhere')
    assert.equal(wrote, '')
  }
  // Another question that comes in its place after the arrow gets no Enter.
  let wrote = ''
  const shown = async () => wrote ? '❯ Yes\n  No' : question(own.workspace)
  assert.equal(await trustOwn(own, own.workspace, { shown, write: (keys) => { wrote += keys }, goesOn: () => true }, 300), 'over')
  assert.equal(wrote, '\x1b[B')
})
test('a slow Claude gets no key twice: the second could answer what comes next', async (t) => {
  const { own } = begin(t)
  own.make(own.workspace)
  for (const slow of ['\x1b[B', '\r']) {
    let screen = question(own.workspace)
    const keys: string[] = []
    const write = (key: string) => {
      keys.push(key)
      setTimeout(() => { screen = key === '\r' ? '❯ Yes\n  No\n another question' : question(own.workspace, true) }, key === slow ? 3000 : 20)
    }
    assert.equal(await trustOwn(own, own.workspace, { shown: async () => screen, write, goesOn: () => true }), 'yes')
    assert.deepEqual(keys, ['\x1b[B', '\r'])
  }
})
const asking = async (t: TestContext) => {
  const { home, browser } = await setUpHome(t)
  writeFileSync(join(home.userHome, 'asks-folder'), '')
  const answers = () => existsSync(join(home.userHome, 'answers')) ? readFileSync(join(home.userHome, 'answers'), 'utf8') : ''
  const page = await LivePage.open(browser)
  await until(() => page.state.installed)
  const begins = async () => { page.tell({ type: 'start', run: page.state.run }); await until(() => page.state.status === 'running') }
  return { home, page, answers, begins }
}
test('in the terminal it goes by itself, also on a narrow screen, and the next question does not', async (t) => {
  const { home, page, answers, begins } = await asking(t)
  writeFileSync(join(home.userHome, 'asks-auto'), '')
  page.tell({ type: 'size', cols: 40, rows: 24 })
  await begins()
  await page.sees('auto?')
  await wait(1000)
  assert.equal(answers(), 'folder\n')
})
test('in the terminal not once somebody types', async (t) => {
  const { page, answers, begins } = await asking(t)
  await begins()
  page.input('\x1b[A')
  await page.sees('enter to confirm')
  await wait(1500)
  assert.equal(answers(), '')
})
test('in the terminal a person answers for any other folder', async (t) => {
  const { home, page, answers, begins } = await asking(t)
  mkdirSync(join(home.userHome, 'claude-workspace'))
  await begins()
  await page.sees('enter to confirm')
  await wait(3500)
  assert.equal(answers(), '')
  assert.equal(page.state.status, 'running')
  page.input('\x1b[B')
  page.input('\r')
  await until(() => answers() === 'folder\n')
})
test('in the terminal it asks about the whole repository: a person answers', async (t) => {
  const { home, page, answers, begins } = await asking(t)
  mkdirSync(join(home.userHome, '.git'))
  await begins()
  await page.sees('and your home folder')
  await wait(3500)
  assert.equal(answers(), '')
})
})
