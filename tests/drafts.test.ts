/** What a person typed and did not send yet: whatever happens, in whatever order, no word of it is lost and none is there twice. */
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const window: any = {}
runInNewContext(readFileSync(new URL('../web/chat/drafts.js', import.meta.url), 'utf8'), { window })
const SEED = Number(process.env.SEED ?? randomInt(1e9)), ROUNDS = Number(process.env.ROUNDS ?? 300)

test('drafts: typed, sent, put back, refused, deleted elsewhere and opened again, in any order', () => {
  for (let round = 0; round < ROUNDS; round++) {
    let state = SEED + round
    const dice = (below: number) => { state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((state ^ state >>> 13) >>> 0) % below }
    let ids = 0, words = 0
    const newId = () => `id${++ids}`
    /** As the page around keeps it. */
    const kept = new Map<string, string>()
    const open = () => window.chatDrafts({ newId, most: 100_000, store: (key: string, draft: object | null) => { draft ? kept.set(key, JSON.stringify(draft)) : kept.delete(key) } })
    let drafts = open()
    const arrived: string[] = [], keys = new Set(['new', 'a', 'b']), did: string[] = []
    const word = () => `w${++words}w`
    const type = (key: string) => {
      const draft = drafts.of(key)
      // The box is closed while its message is on its way.
      if (draft.sent) return
      draft.text = `${draft.text} ${word()}`.trim()
      if (dice(3) === 0) draft.files = [...draft.files, { id: word() }]
      drafts.keep(key)
    }
    for (let step = 0; step < 25; step++) {
      const key = [...keys][dice(keys.size)]!
      const what = ['type', 'type', 'send', 'send', 'said', 'refused', 'put back', 'insert', 'deleted', 'open again'][dice(10)]!
      did.push(`${what} ${key}`)
      const { sent, id } = drafts.of(key)
      if (what === 'type') type(key)
      else if (what === 'send' && !sent && drafts.some(key)) keys.add(drafts.send(key))
      else if (what === 'said' && sent) { arrived.push(JSON.stringify(drafts.of(key).text), JSON.stringify(drafts.of(key).files)); drafts.said(key, id) }
      else if (what === 'said') drafts.said(key, 'another')
      else if (what === 'refused') drafts.refused(key, id)
      else if (what === 'put back') drafts.give(key, word(), [{ id: word() }])
      else if (what === 'insert') {
        // At the end of a word: in the middle it would be another one.
        const ends = [0, ...[...drafts.of(key).text.matchAll(/w\b/g)].map(({ index }) => index + 1)]
        drafts.insert(key, word(), ends[dice(ends.length)]!)
      }
      else if (what === 'deleted' && key !== 'new' && !sent && !drafts.of('new').sent) drafts.move(key, 'new')
      else if (what === 'open again') {
        const stored = Object.fromEntries([...kept].map(([key, draft]) => [key, JSON.parse(draft)]))
        drafts = open()
        // Before the page knows where it is, and what was kept.
        const at = ['new', 'a'][dice(2)]!
        if (dice(2)) drafts.of('').text = word()
        if (dice(2)) type(at)
        drafts.move('', at)
        drafts.load(stored)
      }
      const now = [...keys].map((key) => JSON.stringify(drafts.of(key))).join() + arrived.join()
      const there = (now.match(/w\d+w/g) ?? []).sort(), all = Array.from({ length: words }, (_, i) => `w${i + 1}w`).sort()
      assert.deepEqual(there, all, `SEED=${SEED + round} ROUNDS=1: ${did.join(', ')}`)
    }
  }
})
