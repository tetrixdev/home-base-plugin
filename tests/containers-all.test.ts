/** The part that root runs has tests of its own, with a pretended server: see containers/tests/all.sh. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('containers for other people, as a whole', () => {
  const { status, stdout } = spawnSync(fileURLToPath(new URL('../containers/tests/all.sh', import.meta.url)), { encoding: 'utf8' })
  assert.equal(status, 0, stdout)
})
