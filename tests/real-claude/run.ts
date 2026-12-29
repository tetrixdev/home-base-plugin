/** Run by real-claude.test.ts in a corner without a network. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ChatPage } from '../chat-page.ts'
import { setUpHome, until } from '../helpers.ts'
import { claudeEnv } from '../../src/claude.ts'
import { talk } from '../../src/claude-stream.ts'
import { OURS } from '../../src/our-tools.ts'
import { ROLES, team } from '../../src/team.ts'
import { api, seen, used, wanted } from './api.mjs'

const KEY = 'sk-ant-api03-made-up-for-a-test-00000000'
await new Promise<void>((then) => api.listen(18999, '127.0.0.1', then))
Object.assign(process.env, { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: 'http://127.0.0.1:18999', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' })

// Most of this is about what it asks. Auto has a test of its own.
ChatPage.mode = 'default'

async function begin(t: TestContext) {
  used.clear()
  const { home, browser } = await setUpHome(t, { claude: process.argv[2]!, chat: true, env: { HOME_BASE_AT_ONCE: '1' } })
  mkdirSync(join(home.userHome, '.claude'))
  writeFileSync(join(home.userHome, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] }, mcpServers: { garden: { type: 'stdio', command: process.execPath, args: [fileURLToPath(new URL('../fake-tools/server.mjs', import.meta.url))] } } }))
  // The person's own setting, which must hold here too.
  writeFileSync(join(home.userHome, '.claude/settings.json'), JSON.stringify({ permissions: { deny: ['WebFetch'], defaultMode: 'default' } }))
  return { home, browser }
}

test('talk, allow, refuse, answer, stop, go on after a restart', async (t) => {
  const { home, browser } = await begin(t)
  const made = (name: string) => existsSync(join(home.userHome, 'claude-workspace', name))
  const page = await ChatPage.open(browser)
  page.say('hello')
  await until(() => page.texts('claude').includes('heard hello'), 'an answer', 15_000)
  await page.rest()
  assert.equal(page.state.mode, 'default')
  assert.ok(page.messages.some(({ type }) => type === 'add'), 'the answer came live')

  page.say('weigh')
  await page.sees('heard weigh')
  await page.rest()
  assert.deepEqual(page.texts('thought'), ['I weigh it.'])
  assert.ok(page.all('thought')[0].took >= 50)

  page.say('permission one')
  let ask = await page.open()
  assert.equal(ask.detail, 'touch made.txt')
  assert.ok(ask.rule.includes('touch made.txt'))
  page.act('answer', { item: ask.id, choice: 'no' })
  await page.rest()
  assert.equal(made('made.txt'), false)
  assert.equal(page.all('tool').at(-1).state, 'failed')
  page.say('hello again')
  await page.sees('heard hello again')
  await page.rest()
  page.say('permission two')
  ask = await page.open()
  page.act('answer', { item: ask.id, choice: 'always' })
  await page.rest()
  assert.equal(made('made.txt'), true)
  assert.equal(page.all('tool').at(-1).state, 'done')
  page.say('hello three')
  await page.sees('heard hello three')
  await page.rest()
  page.say('permission three')
  await until(() => page.all('tool').length === 3)
  await page.rest()
  assert.equal(page.all('ask').length, 2, 'it does not ask again')

  // Within one turn it counts at once; taken back, it asks again.
  page.say('twice one')
  page.act('answer', { item: (await page.open()).id, choice: 'always' })
  await page.sees('heard twice one')
  await page.rest()
  assert.equal(page.all('ask').length, 3)
  page.act('take-back', { rule: page.all('ask')[2].rule })
  await until(() => page.messages.some(({ type, rules }) => type === 'allowed' && rules.length === 1))
  page.say('twice two')
  page.act('answer', { item: (await page.open()).id, choice: 'yes' })
  await until(() => page.all('ask').length === 5)
  page.act('answer', { item: (await page.open()).id, choice: 'yes' })
  await page.rest()
  page.act('usage')
  assert.equal((await until(() => page.messages.find(({ type }) => type === 'usage'), 'an answer about the usage', 15_000)).usage, null, 'no subscription here')

  page.say('hello four')
  await page.sees('heard hello four')
  await page.rest()
  page.say('question')
  ask = await page.open()
  assert.equal(ask.questions[0].question, 'Which colour?')
  page.act('answer', { item: ask.id, choice: 'yes', answers: [{ picked: [1] }] })
  await until(() => page.texts('claude').some((text) => /Which colour\?.*Blue/.test(text)), 'the answer arrived')
  await page.rest()

  page.say('long')
  await page.sees('word5 ')
  page.act('stop')
  await page.rest()
  assert.deepEqual(page.texts('note'), ['You stopped Claude here.'])
  page.say('hello five')
  await page.sees('heard hello five')
  await page.rest()

  page.say('slow')
  ask = await page.open()
  page.act('stop')
  await page.rest()
  assert.equal(page.all('ask').at(-1).state, 'gone')
  page.say('hello six')
  await page.sees('heard hello six')
  await page.rest()
  page.say('slow again')
  ask = await page.open()
  page.act('answer', { item: ask.id, choice: 'yes' })
  await until(() => page.all('ask').at(-1).state === 'yes')
  page.act('stop')
  await page.rest()
  const stoppedAt = Date.now()

  // Beside the conversation: a command goes on after Stop, until the person ends it; a helper ends with Stop.
  const work = () => page.state.work.filter(({ over }: any) => !over).map(({ kind, title }: any) => `${kind}: ${title}`)
  page.say('hello again and again')
  await page.sees('heard hello again and again')
  await page.rest()
  page.say('background')
  page.act('answer', { item: (await page.open()).id, choice: 'yes' })
  await until(() => work().join() === 'command: Run beside', 'the command in the list', 10_000)
  await page.rest()
  page.say('long')
  await until(() => page.state.doing === 'writing')
  page.act('stop')
  await page.rest()
  assert.deepEqual(work(), ['command: Run beside'])
  page.say('helper')
  ask = await page.open()
  if (ask.detail !== 'sleep 2; touch late.txt') { page.act('answer', { item: ask.id, choice: 'yes' }); ask = await until(() => page.all('ask').find(({ id, state }) => state === 'open' && id !== ask.id), 'what the helper asks') }
  assert.deepEqual(work(), ['helper: Look around', 'command: Run beside'])
  page.act('end-work', { work: page.state.work[0].id })
  await until(() => work().length === 1, 'the helper has ended')
  await page.rest()
  page.act('end-work', { work: page.state.work.find(({ over }: any) => !over).id })
  await until(() => !work().length, 'the command has ended')
  await page.rest()

  // Another conversation, for which this one makes room, and back: Claude is started again and still knows this one.
  const other = await ChatPage.open(browser, { conversation: null })
  other.say('hello elsewhere')
  await until(() => other.texts('claude').includes('heard hello elsewhere'), 'an answer', 15_000)
  await other.rest()
  assert.ok(!seen.at(-1)!.includes('hello'))
  page.say('hello seven')
  await until(() => page.texts('claude').includes('heard hello seven'), 'an answer', 15_000)
  assert.ok(['hello', 'hello four', 'hello six', 'hello seven'].every((text) => seen.at(-1)!.includes(text)))
  // The command that was stopped would have been done by now.
  await until(() => Date.now() - stoppedAt > 2500)
  assert.equal(made('late.txt'), false)
})
test('what goes on beside a conversation keeps its process', async (t) => {
  const { home, browser } = await begin(t)
  const page = await ChatPage.open(browser)
  const allow = async (until: () => unknown) => {
    for (const end = Date.now() + 15_000; !until(); await new Promise((next) => setTimeout(next, 50))) {
      assert.ok(Date.now() < end, 'in time')
      const ask = page.all('ask').find(({ state, detail }) => state === 'open' && detail !== 'touch asked.txt')
      if (ask) page.act('answer', { item: ask.id, choice: 'yes' })
    }
  }
  // A helper asks, and the turn of the conversation itself is over before that is answered.
  page.say('beside')
  const asked = () => page.all('ask').find(({ detail }) => detail === 'touch asked.txt')
  await allow(asked)
  await page.rest()
  const other = await ChatPage.open(browser, { conversation: null })
  const refused = async () => {
    const before = other.messages.length
    other.say('hello')
    await until(() => other.messages.slice(before).some(({ type }) => type === 'refused'), 'no room is made')
  }
  await refused()
  assert.equal(asked().state, 'open')
  page.act('answer', { item: asked().id, choice: 'yes' })
  await until(() => existsSync(join(home.userHome, 'claude-workspace/asked.txt')), 'the helper went on', 10_000)
  // Its result stays in the list for a while.
  await until(() => page.state.work.every(({ over }: any) => over), 'the helper is done', 10_000)
  await page.rest()

  // Claude tells what it planned only at the end of a turn.
  page.say('timer')
  const planned = () => page.state.work.filter(({ over }: any) => !over)
  await allow(() => planned().length)
  assert.deepEqual(planned().map(({ kind, title }: any) => [kind, title]), [['timer', 'look at the roses']])
  assert.ok(planned()[0].now > Date.now())
  await page.rest()
  await refused()
})
test('a card of a tool, and its own calls', async (t) => {
  const { browser } = await begin(t)
  const page = await ChatPage.open(browser)
  page.say('hello')
  await page.rest()
  // The server may still be starting.
  await until(async () => {
    page.act('tools')
    await new Promise((next) => setTimeout(next, 100))
    return page.messages.findLast(({ type }) => type === 'tools')?.servers?.[0]?.cards === false
  }, 'the garden')
  page.act('card-server', { name: 'garden', may: true })
  page.say('garden')
  page.act('answer', { item: (await page.open()).id, choice: 'yes' })
  const { id: item } = await until(() => page.all('tool').find(({ card }) => card), 'a card', 10_000)
  page.act('card', { item })
  const card = await until(() => page.messages.find(({ type }) => type === 'card'))
  assert.match(card.html, /Look closer/)
  assert.deepEqual(card.reads, ['garden'])
  assert.deepEqual([card.server, card.tool, card.result.structuredContent], ['garden', 'garden', { roses: 3, watered: 0 }])
  page.act('card-call', { item, call: 1, name: 'water', given: {} })
  assert.deepEqual((await until(() => page.messages.find(({ type }) => type === 'card-result'))).result.structuredContent, { roses: 3, watered: 1 })
  assert.deepEqual(page.messages.findLast(({ type }) => type === 'tools')!.servers, [{ name: 'garden', state: 'connected', tools: 3, cards: true }])
})
test('another model, and thinking harder', async (t) => {
  const { browser } = await begin(t)
  const page = await ChatPage.open(browser)
  page.say('hello')
  await page.sees('heard hello')
  await page.rest()
  page.tell({ type: 'models' })
  const { models } = await until(() => page.messages.find(({ type }) => type === 'models'))
  const usual = models.find(({ value }: any) => value === 'default')
  const other = models.find(({ is, efforts }: any) => is !== usual.is && efforts.includes('low'))
  assert.equal(wanted.at(-1)![0], usual.is)
  page.act('choose', { model: other.value, effort: 'low' })
  await until(() => page.state.model.effort === 'low')
  page.say('hello two')
  await page.sees('heard hello two')
  await page.rest()
  assert.deepEqual(wanted.at(-1), [other.is, 'low'])
  page.act('choose', { model: 'default', effort: 'default' })
  await until(() => page.state.model.value === 'default')
  page.say('hello three')
  await page.sees('heard hello three')
  assert.equal(wanted.at(-1)![0], usual.is)
  assert.notEqual(wanted.at(-1)![1], 'low')
  assert.equal(page.texts('note').length, 0)
})
after(() => { api.closeAllConnections(); api.close() })

test('leading: auto and back, said while it works, helpers that wait, and what a stop ends', async (t) => {
  const { home, browser } = await begin(t)
  const made = (name: string) => existsSync(join(home.userHome, 'claude-workspace', name))
  const page = await ChatPage.open(browser)
  page.say('hello')
  await until(() => page.texts('claude').includes('heard hello'), 'an answer', 15_000)
  page.act('mode', { mode: 'auto' })
  await until(() => page.state.mode === 'auto')
  page.say('permission one')
  await until(() => made('made.txt'), 'done without asking')
  await page.rest()
  assert.equal(page.all('ask').length, 0)
  // The service that stands in for Anthropic does no safety check, as for somebody whose account or gateway does not.
  page.say('beside')
  await until(() => page.state.mode === 'default', 'it asks from now on')
  await page.rest()
  assert.equal(made('asked.txt'), false)
  assert.match(page.texts('note').join(), /^Auto does not work here/)

  // Read between two steps of the same turn; what was taken back is not read.
  page.say('slow')
  const ask = await page.open()
  page.say('mind the roses')
  page.say('no, leave them')
  const [roses, leave] = await until(() => { const two = page.all('user').filter(({ state }) => state === 'waiting'); return two.length === 2 ? two : null })
  page.act('cancel', { item: leave.id })
  await until(() => !page.items.has(leave.id))
  assert.equal(page.items.get(ask.id).state, 'open', 'what is said is no answer')
  page.act('answer', { item: ask.id, choice: 'yes' })
  await until(() => page.items.get(roses.id).state === 'sent')
  await until(() => page.texts('claude').some((text) => text.includes('mind the roses')))
  assert.ok(!JSON.stringify(seen).includes('leave them'))
  await page.rest()

  // A stop: what waited comes back, and what a helper waits for ends with it.
  const work = () => page.state.work.filter(({ over }: any) => !over).map(({ kind, title, now }: any) => `${kind}: ${title}: ${now}`)
  // Claude Code does not ask for a command that only sleeps and says a word.
  page.say('waiter')
  await until(() => work()[0] === 'helper: Wait for a build: Waits for Build', 'the helper that waits stays in the list', 10_000)
  assert.equal(work().length, 1)
  await page.rest()
  page.say('slow two')
  await page.open()
  page.say('too late')
  await until(() => page.all('user').some(({ state }) => state === 'waiting'))
  page.act('stop')
  await page.rest()
  await until(() => page.all('user').at(-1).state === 'unsent')
  assert.equal(page.texts('note').at(-1), 'You stopped Claude here. Its helper ended too.')
  assert.deepEqual(work(), [])
  assert.ok(!JSON.stringify(seen).includes('too late'))
})

test('auto that is off in the settings of the person: it asks first and says so', async (t) => {
  const { home, browser } = await begin(t)
  writeFileSync(join(home.userHome, '.claude/settings.json'), JSON.stringify({ permissions: { disableAutoMode: 'disable' } }))
  const page = await ChatPage.open(browser)
  page.tell({ type: 'say', conversation: page.conversation = randomUUID(), id: randomUUID(), text: 'permission one' })
  await until(() => page.all('ask').length, 'a question', 15_000)
  assert.equal(page.state.mode, 'default')
  assert.match(page.texts('note').join(), /^Auto is not possible here, so Claude asks you first/)
})

test('it takes our own tools, and the roles of a team', async (t) => {
  const { home } = await begin(t)
  const reads = join(home.userHome, 'reads'), folder = join(home.userHome, 'work')
  for (const one of [reads, folder]) mkdirSync(one)
  let ended = () => {}
  const over = new Promise<void>((then) => { ended = then })
  const talking = talk({ file: join(process.argv[2]!, 'claude'), folder, env: claudeEnv({ ...process.env, HOME: home.userHome }), umask: 0o022, goOn: null, reads, never: join(home.userHome, 'never'), told: '', roles: team().roles,
    tools: [{ name: 'show_page', about: 'Shows a page', run: () => 'shown' }] }, () => {}, () => ended())
  t.after(async () => { talking.stop(); await over })
  const names = (await talking.started)?.agents.map(({ name }: { name: string }) => name)
  for (const role of ROLES) assert.ok(names.includes(role), role)
  const ours = async () => (await talking.ask({ subtype: 'mcp_status' }))?.mcpServers.find(({ name }: { name: string }) => name === OURS)
  for (let i = 0; i < 50 && (await ours())?.status !== 'connected'; i++) await new Promise((then) => setTimeout(then, 100))
  assert.deepEqual((await ours())?.tools.map(({ name }: { name: string }) => name), ['show_page'])
})
