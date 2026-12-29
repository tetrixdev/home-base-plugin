/** setup/caddy.sh with a real Caddy, in a small server of its own; only the packages are pretended. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { CADDY, noWorld, world } from './world.ts'
import { tempFolder } from './helpers.ts'

const RUN = 'sh setup/caddy.sh home.example.org'
const LOOK = `/usr/bin/curl -s https://home.example.org/api/state; echo; `
const OURS = ['etc/apt/keyrings/home-base-caddy.gpg', 'etc/apt/sources.list.d/home-base-caddy.sources', 'etc/apt/apt.conf.d/52home-base-caddy']
function machine(t: TestContext, files: Record<string, string> = {}) {
  const place = tempFolder(t)
  mkdirSync(join(place, 'etc/apt/sources.list.d'), { recursive: true })
  for (const [name, text] of Object.entries({ empty: '', ...files })) writeFileSync(join(place, name), text)
  return { place, apt: () => existsSync(join(place, 'apt.log')) ? readFileSync(join(place, 'apt.log'), 'utf8').trim().split('\n') : [] }
}
const ours = (place: string) => OURS.filter((name) => existsSync(join(place, name)))

test('the key is that of the makers of Caddy', (t) => {
  const { stdout } = spawnSync('gpg', ['--homedir', tempFolder(t), '--show-keys', '--with-colons', 'setup/caddy.gpg'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' })
  assert.equal(stdout.match(/^pub:/gm)?.length, 1)
  assert.equal(/^fpr:+(\w+):$/m.exec(stdout)?.[1], '65760C51EDEA2017CEA2CA15155B6D79CA56EA34')
})

describe('the site in Caddy', { concurrency: 4, skip: noWorld ?? (existsSync(CADDY) ? false : `no Caddy at ${CADDY}`) }, () => {
test('without curl and Caddy: both come, Caddy from its makers, and again changes nothing', async (t) => {
  const { place, apt } = machine(t)
  const said = await world(place, `${RUN}; echo "code $?"; ${LOOK} ${RUN} >/dev/null 2>&1; echo "again $?"; ${LOOK}`)
  assert.match(said, /package source of Caddy's makers[^]*https:\/\/home\.example\.org works\.[^]*code 0\n\{"localOnly":false\}\nagain 0\n\{"localOnly":false\}\n$/)
  assert.doesNotMatch(said, /already uses port|old one/)
  assert.deepEqual(apt(), ['install -y curl', 'update -qq', 'install -y caddy/any-version'])
  assert.deepEqual(ours(place), OURS)
  assert.deepEqual(readFileSync(join(place, OURS[0]!)), readFileSync(join(import.meta.dirname, '../setup/caddy.gpg')))
  assert.match(readFileSync(join(place, OURS[1]!), 'utf8'), /^URIs: https:\/\/dl\.cloudsmith\.io\/public\/caddy\/stable\/deb\/debian$[^]*^Signed-By: \/etc\/apt\/keyrings\/home-base-caddy\.gpg$/m)
  assert.deepEqual(readdirSync(join(place, 'etc/caddy/conf.d')), ['home-base.caddy'])
  assert.equal(readFileSync(join(place, 'etc/caddy/Caddyfile'), 'utf8').match(/^import/gm)?.length, 1)
})
test('an old Caddy stays, with its site and without a new source; it is said', async (t) => {
  const { place, apt } = machine(t, { 'old-caddy': '', sites: 'another.example.org {\n respond other\n}\n' })
  const said = await world(place, `${RUN}; echo "code $?"; ${LOOK} /usr/bin/curl -s https://another.example.org/`)
  assert.match(said, /Your Caddy is v2\.6\.2, an old one[^]*left as it is[^]*code 0\n\{"localOnly":false\}\nother$/)
  assert.deepEqual([apt(), ours(place)], [['install -y curl'], []])
})
test('the source is there already: used as it is, and no second one', async (t) => {
  const { place, apt } = machine(t)
  const list = 'deb [signed-by=/x.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main\n'
  writeFileSync(join(place, 'etc/apt/sources.list.d/caddy-stable.list'), list)
  assert.match(await world(place, `${RUN}; echo "code $?"; ${LOOK}`), /code 0\n\{"localOnly":false\}\n$/)
  assert.deepEqual([apt().at(-1), ours(place)], ['install -y caddy/any-version', ['etc/apt/apt.conf.d/52home-base-caddy']])
  assert.equal(readFileSync(join(place, 'etc/apt/sources.list.d/caddy-stable.list'), 'utf8'), list)
})
test('the source gives nothing: it is taken away, and home base stays as it was', async (t) => {
  const { place } = machine(t, { 'no-internet': '' })
  assert.match(await world(place, `${RUN}; echo "code $?"; ./home-base address`), /source is taken away again\.\ncode 1\nHome base is only reached on this machine/)
  assert.deepEqual(ours(place), [])
})
})
