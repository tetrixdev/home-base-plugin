/** What was deleted can come back for 30 days, whole, and only for whose it is. Without a server, with a clock of our own. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatRecord } from '../src/chat-record.ts'
import { tempFolder } from './helpers.ts'

const DAY = 24 * 3600_000

test('a deleted group comes back as it was, also after a restart, and nothing goes for good before its 30 days', async (t) => {
  const folder = tempFolder(t)
  let day = 0
  const open = () => new ChatRecord(folder, () => 1e12 + day * DAY)
  let record = open()
  t.after(() => record.close())
  record.group('me')
  const garden = record.addGroup('me', 'Garden').id
  for (const id of ['open', 'closed', 'before']) {
    record.create('me', id, `about ${id}`, '/', garden)
    record.add(id, { kind: 'claude', state: 'done', text: `roses in ${id}` })
  }
  record.mark('closed', 'archived', true)
  const found = async () => { const all = []; for await (const { conversation } of record.search('me', ['roses'])) all.push(conversation); return [...new Set(all)].sort() }
  const seen = async () => ({ groups: record.groups('me').map(({ name }) => name), open: record.inGroup(garden).map(({ id }) => id), closed: record.closed(garden), found: await found() })
  record.throwAway('me', 'before')
  const whole = { groups: ['General', 'Garden'], open: ['open'], closed: 1, found: ['closed', 'open'] }
  assert.deepEqual(await seen(), whole)

  day = 5
  record.throwGroupAway('me', garden)
  assert.deepEqual(await seen(), { groups: ['General'], open: [], closed: 0, found: [] })
  record.close()
  record = open()
  // Nobody else has anything to say about it.
  assert.deepEqual(record.thrown('other'), [])
  record.bringBack('other', garden)
  assert.deepEqual(record.toForget('other', garden), { conversations: [], groups: [] })
  assert.deepEqual((await seen()).groups, ['General'])
  record.bringBack('me', garden)
  // What was deleted before the group was deleted for a reason of its own.
  assert.deepEqual(await seen(), whole)
  assert.deepEqual(record.since('closed', 0).map((item) => 'text' in item && item.text), ['roses in closed'])

  record.throwGroupAway('me', garden)
  const goes = () => { const { conversations, groups } = record.toForget('me', null); return [...conversations.sort(), ...groups] }
  day = 29
  assert.deepEqual(goes(), [])
  day = 31
  assert.deepEqual(goes(), ['before'])
  day = 34
  assert.deepEqual(goes(), ['before'])
  day = 36
  assert.deepEqual(goes(), ['before', 'closed', 'open', garden])
})
