/** Run by real-claude.test.ts in a corner without a network. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { ChatPage } from '../chat-page.ts'
import { send, setUpHome, tempFolder, until } from '../helpers.ts'
import { api, last } from './api.mjs'

const KEY = 'sk-ant-api03-made-up-for-a-test-00000000'
/** A real one, of one pixel: Claude looks at pictures itself before it sends them on. */
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+v//Z', 'base64')
await new Promise<void>((then) => api.listen(18999, '127.0.0.1', then))
Object.assign(process.env, { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: 'http://127.0.0.1:18999', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' })
// These are about its questions; a new conversation begins in auto otherwise.
ChatPage.mode = 'default'

async function begin(t: TestContext, place = tempFolder(t)) {
  const { home, browser } = await setUpHome(t, { claude: process.argv[2]!, chat: true, place })
  mkdirSync(join(home.userHome, '.claude'))
  writeFileSync(join(home.userHome, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] } }))
  writeFileSync(join(home.userHome, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }))
  writeFileSync(join(home.userHome, '.claude/CLAUDE.md'), 'The person likes short answers.')
  return { home, browser }
}

test('a picture arrives, a file opens without a question, writing beside it asks', async (t) => {
  const { home, browser } = await begin(t)
  const upload = async (name: string, bytes: Buffer, view = Buffer.alloc(0)) => {
    const { id } = (await browser.post('/api/files/begin', { name, type: '', size: bytes.length, viewSize: view.length })).body
    for (const [part, all] of [['view', view], ['file', bytes]] as const) if (all.length)
      assert.equal((await send(browser.port, 'POST', `/api/files/piece?id=${id}&part=${part}&at=0`, browser.headers({ Origin: home.site.origin, 'Content-Type': 'application/octet-stream' }), all)).status, 200)
    return id as string
  }
  const page = await ChatPage.open(browser)
  const says = (text: string, files?: string[]) => page.tell({ type: 'say', conversation: page.conversation ??= crypto.randomUUID(), id: crypto.randomUUID(), text, files, mode: ChatPage.mode })
  // Attached later than Claude started, too: the folder is given at the start.
  says('hello')
  await until(() => page.texts('claude').includes('heard hello'), 'an answer', 15_000)
  await page.rest()
  says('read it', [await upload('cat.jpg', JPEG, JPEG), await upload('notes.txt', Buffer.from('remember the milk'))])
  await until(() => page.all('claude').some(({ text }) => /with .*remember the milk/.test(text)), 'Claude opened it', 15_000)
  await page.rest()
  assert.equal(page.all('ask').length, 0, 'without a question')
  assert.match(JSON.stringify(last.asked), /"type":"image","source":\{"type":"base64","media_type":"image\/jpeg"/)

  // The folder is one it may read, not one where it does as it likes.
  for (const word of ['write', 'edit']) {
    says(`${word} it`)
    const ask = await until(() => page.all('ask').find(({ state }) => state === 'open'), `a question before it can ${word}`, 15_000)
    page.act('answer', { item: ask.id, choice: 'no' })
    await page.rest()
  }
  const { system } = last.asked as any
  const told = JSON.stringify(system)
  assert.match(told, /You are/, 'its own instructions are still there')
  assert.match(told, /\[\[file: /)
  assert.match(JSON.stringify(last.asked), /The person likes short answers/, 'their own instructions are still there')
})
/** The stand-in answers the same words only once. */
let n = 0
const SECRET = 'NOBODY-MAY-READ-THIS-KEY-OF-KEYS'
/** For a shell. The star keeps its meaning only in what is added after it. */
const typed = (path: string) => path.replace(/[^\w/.-]/g, '\\$&')
for (const name of ['data', 'a (b) [c] {d,e}', 'q ) \\ *!#x,Bash(y'])
test(`handing over a file does not get round the questions: Claude cannot read the copy (${name})`, async (t) => {
  const place = join(tempFolder(t), name)
  mkdirSync(join(place, 'data'), { recursive: true })
  writeFileSync(join(place, 'data/handed.key'), SECRET)
  const { home, browser } = await begin(t, place)
  const at = join(tempFolder(t), 'id')
  writeFileSync(at, 'PRIVATE-KEY')
  // Also where its own folder is one with the data of home base in it.
  for (const folder of [null, home.place]) {
    if (folder) home.store.setNote(`terminal:${home.owner.id}`, JSON.stringify({ folder }))
    const page = await ChatPage.open(browser)
    const conversation = page.conversation = crypto.randomUUID()
    const says = async (text: string) => {
      const before = page.all('claude').length
      page.tell({ type: 'say', conversation, id: crypto.randomUUID(), text, mode: ChatPage.mode })
      const asks = () => page.all('ask').find(({ state }) => state === 'open')
      await until(() => asks() || (page.all('claude').length > before && page.state.doing === 'idle'), text, 15_000)
      const ask = asks()
      if (ask) page.act('answer', { item: ask.id, choice: 'no' })
      await page.rest()
      return Boolean(ask)
    }
    const looks = async (word: string, path: string, more = '') => { last.at = (word === 'cat' ? typed(path) : path) + more; return says(`${word} ${++n}`) }
    assert.ok(await looks('peek', at), 'the file itself: it asks')
    await says(`hand ${++n}\n\n[[file: ${at}]]`)
    const [{ files: [copy] }] = (await until(() => page.all('file')[0]?.state === 'done' && page.all('file'), 'the copy')) as any[]
    const from = ['handed', 'files'].find((from) => existsSync(join(home.folder, from, home.owner.id, copy.id)))!
    const copied = join(home.folder, from, home.owner.id, copy.id, 'file', copy.name)
    assert.equal(statSync(copied).size, 11)
    assert.equal((await browser.get(`/api/files/read?id=${copy.id}`)).body, 'PRIVATE-KEY', 'the person gets it as it was')
    await looks('peek', copied)
    assert.match(page.texts('claude').at(-1), /denied by your permission settings/, 'the rule holds, whatever the name of the folder')
    // One with a star gets past the rule when this is inside its own folder.
    for (const [path, more] of [[copied, ''], [join(home.folder, from), '/*/*/file/*'], [join(home.folder, from), '/*/*/about.json'], [join(home.folder, 'handed.key'), ''], [home.folder, '/hand*.key']] as const)
      await looks('cat', path, more)
    await looks('peek', join(home.folder, 'handed.key'))
    const all = JSON.stringify(last.asked)
    assert.ok(!all.includes('PRIVATE-KEY') && !all.includes(SECRET), 'Claude got what is in it, or the key')
  }
})
test('in auto: the files of the person stay as they are, and a copy that was handed over stays closed', async (t) => {
  const place = tempFolder(t)
  mkdirSync(join(place, 'data'), { recursive: true })
  writeFileSync(join(place, 'data/handed.key'), SECRET)
  const { home, browser } = await begin(t, place)
  const page = await ChatPage.open(browser)
  const conversation = page.conversation = crypto.randomUUID()
  const says = async (text: string, files?: string[]) => {
    // Without its check Claude Code leaves auto, so every step begins with it again.
    if (page.all('user').length) {
      page.act('mode', { mode: 'auto' })
      await until(() => page.state.mode === 'auto', 'auto')
    }
    const before = page.all('claude').length
    page.tell({ type: 'say', conversation, id: crypto.randomUUID(), text, files, mode: 'auto' })
    await until(() => page.all('claude').length > before && page.state.doing === 'idle', text, 15_000)
    return page.texts('claude').at(-1) as string
  }
  /** What Claude got back from it. After a refusal more can stand behind that, so it is looked up in what Claude sent. */
  const use = async (tool: string, input: object) => {
    last.tool = [tool, input] as any
    const words = `use ${++n}`
    await says(words)
    const { messages } = last.asked as any
    const from = messages.findLastIndex(({ role, content }: any) => role === 'user' && JSON.stringify(content).includes(words))
    const results = messages.slice(from + 1).flatMap(({ content }: any) => Array.isArray(content) ? content : []).filter(({ type }: any) => type === 'tool_result')
    assert.equal(results.length, 1, `${tool} was tried`)
    return JSON.stringify(results[0].content)
  }
  const words = Buffer.from('remember the milk')
  const { id } = (await browser.post('/api/files/begin', { name: 'notes.txt', type: '', size: words.length, viewSize: 0 })).body
  assert.equal((await send(browser.port, 'POST', `/api/files/piece?id=${id}&part=file&at=0`, browser.headers({ Origin: home.site.origin, 'Content-Type': 'application/octet-stream' }), words)).status, 200)
  assert.match(await says(`read ${++n}`, [id]), /remember the milk/)
  const folder = join(home.folder, 'files', home.owner.id, id)
  const tree = () => (readdirSync(folder, { recursive: true }) as string[]).sort()
  const was = tree()
  const path = join(folder, was.find((name) => name.endsWith('notes.txt'))!)
  for (const [tool, input] of [['Edit', { file_path: path, old_string: 'milk', new_string: 'tea' }], ['Write', { file_path: `${path}.new`, content: 'x' }], ['Bash', { command: `echo tea >> ${typed(path)}`, description: 'Add' }]] as const) {
    assert.match(await use(tool, input), /Auto mode is unavailable/, `${tool} needs the check, which is not there`)
    assert.equal(readFileSync(path, 'utf8'), 'remember the milk')
    assert.deepEqual(tree(), was)
  }

  // Claude did not read this one itself, so its words can only come from the copy.
  const at = join(tempFolder(t), 'id')
  writeFileSync(at, 'PRIVATE-KEY')
  await says(`hand ${++n}\n\n[[file: ${at}]]`)
  const [copy] = (await until(() => page.all('file')[0]?.state === 'done' && page.all('file')[0].files, 'the copy')) as any[]
  const from = ['handed', 'files'].find((from) => existsSync(join(home.folder, from, home.owner.id, copy.id)))!
  const copied = join(home.folder, from, home.owner.id, copy.id, 'file', copy.name)
  assert.equal(statSync(copied).size, 11)
  assert.match(await use('Read', { file_path: copied }), /denied by your permission settings/)
  for (const what of [typed(copied), `${typed(join(home.folder, from))}/*/*/file/*`, typed(join(home.folder, 'handed.key')), `${typed(home.folder)}/hand*.key`])
    await use('Bash', { command: `cat ${what}`, description: 'Look' })
  await use('Read', { file_path: join(home.folder, 'handed.key') })
  const all = JSON.stringify(last.asked)
  assert.ok(!all.includes('PRIVATE-KEY') && !all.includes(SECRET), 'Claude got what is in it, or the key')
})
after(() => { api.closeAllConnections(); api.close() })
