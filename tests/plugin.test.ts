/** The plugin only passes on commands, so each of them has to exist. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cli } from './cli.ts'
import { tempFolder } from './helpers.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path: string) => readFileSync(join(root, path), 'utf8')

test('the plugin is where the marketplace says, and names only commands that exist', async (t) => {
  const { name, plugins } = JSON.parse(read('.claude-plugin/marketplace.json'))
  const [plugin] = plugins
  const { name: own } = JSON.parse(read(join(plugin.source, '.claude-plugin/plugin.json')))
  assert.deepEqual([name, plugin.name, own], ['home-base', 'home-base', 'home-base'])
  const skill = read(join(plugin.source, 'skills/home-base/SKILL.md'))
  assert.match(skill, /^---\nname: home-base\ndescription: .+\n---\n/)
  const said = cli(t, tempFolder(t), 'help')
  await said.ended
  const known = [...said.output().matchAll(/^ {2}([a-z]+)/gm)].map(([, word]) => word)
  const used = [...skill.matchAll(/`HB ([a-z]+)/g)].map(([, word]) => word)
  assert.ok(used.length > 5)
  for (const word of used) assert.ok(known.includes(word), word)
  assert.ok(said.output().includes('--chat') && existsSync(join(root, 'setup')))
})
