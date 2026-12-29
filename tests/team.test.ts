/** Teams, and the pages that Claude shows: what needs no browser and no Claude. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { ChatPage } from './chat-page.ts'
import { setUpHome, until } from './helpers.ts'
import { ChatRecord } from '../src/chat-record.ts'
import { answerOf, type OurTool } from '../src/our-tools.ts'
import { ROLES, team } from '../src/team.ts'

test('what a team is told: every role whole, with the rules for all, and nothing left to fill in', () => {
  const { lead, roles } = team()
  assert.deepEqual(Object.keys(roles), [...ROLES])
  for (const [name, { description, prompt }] of Object.entries(roles)) {
    assert.ok(description.length > 20 && !description.startsWith('Use:'), name)
    assert.match(prompt, /^You are /, name)
    assert.match(prompt, /## Rules for every helper/, name)
    // Claude Code does not give a helper what the lead is told.
    assert.match(prompt, /never write `\[hidden: ...\]` into a file/, name)
    assert.match(prompt, /knowledge find/, name)
  }
  for (const words of [lead, ...Object.values(roles).map(({ prompt }) => prompt)]) {
    assert.ok(!/\{\{|team-kit/.test(words))
    assert.match(words, /only for an actual release/)
  }
})

test('our own tools answer as the protocol wants', async () => {
  const tools: OurTool[] = [{ name: 'say', about: 'Says it', takes: { words: { about: 'what' }, loud: { about: 'how', optional: true } }, run: ({ words }) => { if (words === 'bad') throw new Error('Not that.'); return `said ${words}` } }]
  const ask = (method: string, params?: object, id: number | undefined = 1) => answerOf(tools, { jsonrpc: '2.0', id, method, params })
  assert.equal((await ask('initialize', { protocolVersion: '2025-11-25' }))?.result.protocolVersion, '2025-11-25')
  assert.deepEqual((await ask('tools/list'))?.result.tools[0].inputSchema.required, ['words'])
  assert.equal((await ask('tools/call', { name: 'say', arguments: { words: 'hello' } }))?.result.content[0].text, 'said hello')
  for (const given of [{ words: 'bad' }, { words: 7 }, { words: ' ' }, {}, undefined]) assert.equal((await ask('tools/call', { name: 'say', arguments: given }))?.result.isError, true)
  assert.ok((await ask('tools/call', { name: 'other' }))?.error)
  assert.equal(await answerOf(tools, { jsonrpc: '2.0', method: 'notifications/initialized' }), null)
})

function recordIn(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'home-base-team-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  let now = 1000
  const open = () => new ChatRecord(folder, () => ++now)
  return { open, record: open() }
}
test('the work of helpers: each waking is a stretch of its own, a restart cuts off, and it goes with its conversation', (t) => {
  let { open, record } = recordIn(t)
  const [id, other] = [randomUUID(), randomUUID()]
  for (const one of [id, other]) record.create('me', one, 'x', '/', record.group('me').id)
  record.setTeam(id)
  assert.deepEqual([id, other].map((one) => record.conversation('me', one)?.team), [true, false])
  record.helperBegins(id, 'a', 'builder', 'Make it')
  record.helperBegins(id, 'a', 'builder', 'Make it')
  record.helperEnds(id, 'a', 'done', 'It is made')
  // A waking does not say again what it is for.
  assert.equal(record.helperBegins(id, 'a', '', 'Helper').title, 'Make it')
  record.helperBegins(id, 'b', 'critic', 'Look')
  record.helperEnds(id, 'b', 'stopped')
  record.helperBegins(other, 'c', '', 'Elsewhere')
  record.close()
  record = open()
  assert.deepEqual(record.stretches(id, 10).map(({ helper, role, how }) => [helper, role, how]), [['a', 'builder', 'done'], ['a', 'builder', 'cut'], ['b', 'critic', 'stopped']])
  assert.ok(record.stretches(id, 10).every(({ began, ended }) => ended! >= began))
  record.remove(id)
  assert.deepEqual(record.stretches(id, 10), [])
  assert.equal(record.stretches(other, 10).length, 1)
  record.close()
})

test('a team is only where it was chosen, and cannot be chosen later', async (t) => {
  const { home, browser } = await setUpHome(t, { chat: true })
  const page = await ChatPage.open(browser)
  const say = (text: string, team?: boolean) => page.tell({ type: 'say', conversation: page.conversation ??= randomUUID(), id: randomUUID(), text, team })
  say('hello')
  await page.rest()
  say('more', true)
  await page.sees('you said more')
  await page.rest()
  assert.equal(page.state.team, false)
  page.conversation = null
  say('with others', true)
  await until(() => page.state.team)
  await page.sees('you said with others')
  const told = home.starts().map(({ args }: { args: string[] }) => args[args.indexOf('--append-system-prompt') + 1]!)
  assert.equal(told.length, 2)
  assert.ok(!told[0]!.includes('You are the Lead') && told[1]!.includes('You are the Lead'))
  // The stand-in knows no roles, and that is told.
  assert.match(page.texts('note').join(), /did not take the roles of the team/)
})
