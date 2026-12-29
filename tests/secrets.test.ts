import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { claudeEnv } from '../src/claude.ts'
import type { Section } from '../src/app.ts'
import type { Lends } from '../src/chat.ts'
import { Door } from '../src/door.ts'
import { Secrets, readLimits } from '../src/secrets.ts'
import { Store } from '../src/store.ts'
import { unsent } from '../src/unsent.ts'
import { ChatPage } from './chat-page.ts'
import { Browser, setUpHome, tempFolder, until } from './helpers.ts'

const madeUp = () => randomBytes(24).toString('hex')
/** Runs what a Claude that home base started would run. */
function run(env: Record<string, string>, file: string, args: string[], { input = '', cwd = '/' } = {}) {
  const child = spawn(file, args, { env, cwd, stdio: 'pipe' })
  const said = { out: '', err: '', all: '' }
  child.stdout.on('data', (data) => { said.out += data; said.all += data })
  child.stderr.on('data', (data) => { said.err += data; said.all += data })
  child.stdin.on('error', () => {}).end(input)
  return Object.assign(said, { child, code: new Promise<number | null>((done) => child.on('close', done)), exit: new Promise<number | null>((done) => child.on('exit', done)) })
}
async function claude(t: TestContext) {
  const place = tempFolder(t)
  const store = new Store(join(place, 'data'))
  const secrets = new Secrets(store)
  const door = await Door.open(secrets)
  t.after(async () => { await door.close(); store.close() })
  const base = claudeEnv({ PATH: process.env.PATH, HOME: place })
  const pass = door.pass(base)
  const env = { ...base, ...pass.env }
  const around = async (command: string, more = {}) => {
    const ran = run(env, pass.env.CLAUDE_CODE_SHELL_PREFIX!, [command], more)
    const code = await ran.code
    return { ...ran, code }
  }
  return { place, store, secrets, door, pass, env, around }
}
/** Stands in for a service on the internet. */
async function service(t: TestContext) {
  const asked: { method: string; path: string; key: string; body: string }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const key = String(req.headers.authorization ?? req.headers['x-key'])
    asked.push({ method: req.method!, path: req.url!, key, body })
    if (req.url === '/away') return void res.writeHead(302, { location: `http://127.0.0.1:1/?key=${key}` }).end()
    if (req.url === '/no') return void res.writeHead(401).end(`${key} is wrong`)
    res.end(JSON.stringify({ servers: ['one'], you: key }))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  return { asked, at: `127.0.0.1:${(server.address() as AddressInfo).port}` }
}

test('the page: a passkey for exactly this key, and never the key back', async (t) => {
  const { home, browser, laptop } = await setUpHome(t)
  const value = madeUp()
  const limits = { about: 'my servers', to: ['https://API.example.org/v1'], writes: false }
  const confirmed = async (path: string, body: object) => laptop.use((await browser.post(`${path}/confirm`, body)).body, home.site.origin)
  const save = async (body: object) => browser.post('/api/keys/save', { ...body, confirmation: await confirmed('/api/keys/save', body) })

  assert.equal((await browser.post('/api/keys/save', { name: 'hetzner', value, limits })).status, 400, 'not without a passkey')
  const confirmation = await confirmed('/api/keys/save', { name: 'hetzner', value, limits })
  assert.equal((await browser.post('/api/keys/save', { name: 'hetzner', value, limits: { ...limits, writes: true }, confirmation })).status, 400, 'not for something else')
  assert.deepEqual(home.secrets.list(), [])
  assert.equal((await save({ name: 'hetzner', value, limits })).status, 200)

  const listed = await browser.get('/api/keys')
  assert.deepEqual(listed.body.keys.map(({ name, about, to, writes, runs, header, before }: any) => ({ name, about, to, writes, runs, header, before })),
    [{ name: 'hetzner', about: 'my servers', to: ['api.example.org'], writes: false, runs: false, header: 'Authorization', before: 'Bearer ' }])
  assert.ok(!listed.bytes.includes(value))
  for (const file of ['home-base.sqlite', 'home-base.sqlite-wal']) if (existsSync(join(home.folder, file))) assert.ok(!readFileSync(join(home.folder, file)).includes(value), `not in ${file}`)
  assert.equal((await new Browser(home).get('/api/keys')).status, 401)

  assert.equal((await save({ name: 'hetzner', value: '', limits: { ...limits, writes: true } })).status, 200, 'a change keeps the key')
  assert.equal(home.secrets.find('hetzner')!.writes, true)
  assert.ok(home.secrets.hider.finds(value))
  for (const [body, words] of [
    [{ name: 'Not So', value, limits }, /short name/], [{ name: 'short', value: 'abc', limits }, /too short/], [{ name: 'none', value: '', limits }, /Fill in/],
    [{ name: 'nowhere', value, limits: {} }, /Say where/], [{ name: 'odd', value, limits: { to: ['a b'] } }, /not an address/], [{ name: 'lines', value: `${value}\n${value}`, limits }, /several lines/],
    [{ name: 'path', value, limits: { runs: true, variable: 'PATH' } }, /already means/],
  ] as const) assert.match((await browser.post('/api/keys/save/confirm', body)).body.error, words)

  const gone = { name: 'hetzner' }
  assert.equal((await browser.post('/api/keys/delete', gone)).status, 400)
  assert.equal((await browser.post('/api/keys/delete', { ...gone, confirmation: await confirmed('/api/keys/delete', gone) })).status, 200)
  assert.deepEqual(home.secrets.list(), [])
  assert.equal((await browser.post('/api/keys/delete/confirm', gone)).status, 404)
})
test('confirmed with a phone, which shows what it is about', async (t) => {
  const { home, browser, laptop } = await setUpHome(t, { origin: 'https://home.example.org' })
  const phone = new Browser(home)
  const body = { name: 'hetzner', value: madeUp(), limits: { to: ['api.example.org'] } }
  const { request, secret, number } = (await browser.post('/api/keys/save/phone', body)).body
  const look = (await phone.post('/api/phone/look', { request })).body
  assert.equal(look.words, 'Save the key hetzner? It may read at api.example.org.')
  const confirmation = { request, secret }
  assert.deepEqual((await browser.post('/api/keys/save', { ...body, confirmation })).body, { waiting: true })
  const passkey = laptop.use((await phone.post('/api/phone/options', { request, number })).body, home.site.origin)
  assert.deepEqual((await phone.post('/api/phone/allow', { request, number, passkey })).body, { changes: true })
  assert.notEqual((await browser.post('/api/keys/save', { ...body, value: madeUp(), confirmation })).status, 200)
  assert.deepEqual(home.secrets.list().length, 0)
})
test('request: the key goes only where it may, and does not come back', async (t) => {
  const { secrets, env, store } = await claude(t)
  const { asked, at } = await service(t)
  const value = madeUp()
  secrets.save('hetzner', value, readLimits({ about: 'servers', to: [at] }))
  const say = async (...args: string[]) => { const ran = run(env, 'secrets', args); return { status: await ran.code, ...ran } }

  assert.match((await say('list')).out, /^hetzner: servers\n  request: 127\.0\.0\.1:\d+, only reading\n$/)
  const got = await say('request', '--with', 'hetzner', `http://${at}/v1/servers`)
  assert.deepEqual([got.status, JSON.parse(got.out)], [0, { servers: ['one'], you: 'Bearer [hidden: hetzner]' }])
  assert.deepEqual(asked, [{ method: 'GET', path: '/v1/servers', key: `Bearer ${value}`, body: '' }])
  assert.match(secrets.list()[0]!.usedFor!, /^GET 127\.0\.0\.1:\d+\/v1\/servers$/)
  assert.ok(Math.abs(secrets.list()[0]!.usedAt! - store.now()) < 5000)

  for (const [args, words] of [
    [['--with', 'hetzner', 'DELETE', `http://${at}/v1/servers/1`], /only be used to read/], [['--with', 'hetzner', 'https://elsewhere.example.org/'], /may not go to elsewhere/],
    [['--with', 'hetzner', `http://${at}@elsewhere.example.org/`], /may not go to elsewhere/], [['--with', 'nothing', `http://${at}/`], /no key called nothing.*There is: hetzner/],
  ] as const) {
    const refused = await say('request', ...args)
    assert.equal(refused.status, 1)
    assert.match(refused.err, words)
  }
  const away = await say('request', '--with', 'hetzner', `http://${at}/away`)
  assert.match(away.err, /302 Found, to http:\/\/127\.0\.0\.1:1\/\?key=Bearer(%20| )\[hidden: hetzner\]/)
  assert.equal((await say('request', '--with', 'hetzner', `http://${at}/no`)).out, 'Bearer [hidden: hetzner] is wrong')
  assert.match((await say('run', '--with', 'hetzner', '--', 'env')).err, /may not be used by commands/)
  assert.equal(asked.length, 3)

  secrets.save('hetzner', '', readLimits({ to: [at], writes: true, header: 'X-Key', before: '' }))
  await say('request', '--with', 'hetzner', 'POST', `http://${at}/v1/servers`, '--data', '{"name":"two"}', '--header', 'x-key: mine')
  assert.deepEqual(asked.at(-1), { method: 'POST', path: '/v1/servers', key: value, body: '{"name":"two"}' })

  // Where the person allowed it, and still not where anybody on the way can read it. The name exists nowhere.
  secrets.save('hetzner', '', readLimits({ to: [at, 'service.invalid'] }))
  const open = await say('request', '--with', 'hetzner', 'http://service.invalid/v1')
  assert.equal(open.status, 1)
  assert.match(open.err, /begin with https/)
})
test('a call begins with what was said before, and not with a key in that', async (t) => {
  let live!: Lends
  const { home, browser } = await setUpHome(t, { chat: true, change: (all: Section[]) => { live = all[0]!.live as unknown as Lends; return all } })
  const page = await ChatPage.open(browser)
  const value = madeUp()
  // Said before home base knew that it is a key.
  page.say(`the word is ${value}`)
  await page.sees(value)
  await page.rest()
  home.secrets.save('hetzner', value, readLimits({ to: ['api.example.org'] }))
  const lent = await live.lend(home.owner.id, page.conversation!, true, { group: null, folder: null, mode: null }, { hangUp: async () => {}, changed() {} })
  assert.ok(typeof lent === 'object')
  assert.match(lent.about.before, /Person: the word is \[hidden: hetzner\][^]*Claude: /)
  assert.ok(!JSON.stringify(lent.about).includes(value))
  lent.hungUp('')
})
test('run: the command has the key, and what it says does not', async (t) => {
  const { secrets, env, place } = await claude(t)
  const value = madeUp()
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  const out = join(place, 'written')
  const ran = run({ ...env, OUT: out }, 'secrets', ['run', '--with', 'github', '--', 'sh', '-c', 'cat; echo "it is $GH_TOKEN"; echo "$GH_TOKEN" >&2; printf %s "$GH_TOKEN" > "$OUT"; exit 7'], { input: 'typed in\n' })
  assert.equal(await ran.code, 7)
  assert.deepEqual([ran.out, ran.err], ['typed in\nit is [hidden: github]\n', '[hidden: github]\n'])
  assert.equal(readFileSync(out, 'utf8'), value)
  secrets.save('second', madeUp(), readLimits({ runs: true, variable: 'GH_TOKEN' }))
  const both = run(env, 'secrets', ['run', '--with', 'github', '--with', 'second', '--', 'true'])
  assert.equal(await both.code, 1)
  assert.match(both.err, /both go in \$GH_TOKEN/)
  const line = run(env, 'secrets', ['run', '--with', 'github', 'echo $GH_TOKEN | tr a-z A-Z'])
  assert.equal((await line.code), 0)
  assert.match(secrets.list().find(({ name }) => name === 'github')!.usedFor!, /^echo \$GH_TOKEN/)
})
test('around every command: what it says is clean, and everything else stays as it was', async (t) => {
  const { secrets, around, env, pass, place } = await claude(t)
  const value = madeUp()
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  writeFileSync(join(place, 'env'), `TOKEN=${value}\n`)
  const [said, failed, big, quiet, input] = await Promise.all([
    around(`cat '${place}/env'; echo "it's $((1 + 1))"; cat '${place}/env' >&2`), around(`cat '${place}/env'; exit 3`),
    around('head -c 5000000 /dev/zero | tr "\\0" x'), around('true'), around('cat', { input: `piped ${value}` }),
  ])
  assert.deepEqual([said.code, said.out, said.err], [0, "TOKEN=[hidden: github]\nit's 2\n", 'TOKEN=[hidden: github]\n'])
  assert.deepEqual([failed.code, failed.out], [3, 'TOKEN=[hidden: github]\n'])
  assert.equal(big.out.length, 5_000_000)
  assert.deepEqual([quiet.code, quiet.all], [0, ''])
  assert.equal(input.out, 'piped [hidden: github]')

  // A key in two halves with a pause in between is a key too, as long as the pause is short.
  const halves = await around(`printf ${value.slice(0, 20)}; printf '${value.slice(20)}\\n'`)
  assert.equal(halves.out, '[hidden: github]\n')

  // Ended by a signal, what it said until then is there.
  const long = run(env, pass.env.CLAUDE_CODE_SHELL_PREFIX!, [`echo ${value}; sleep 30`])
  await until(() => long.out.includes('hidden'))
  long.child.kill('SIGTERM')
  assert.equal(await long.exit, 143)
  // A server that is left behind goes on, and goes on being filtered.
  const left = run(env, pass.env.CLAUDE_CODE_SHELL_PREFIX!, [`(sleep .5; echo late ${value}) & echo first`])
  assert.equal(await left.exit, 0)
  await until(() => left.out.includes('late [hidden: github]'))
  assert.match(left.out, /^first\n/)
})
test('without home base nothing is shown, and the command is still done', async (t) => {
  const { secrets, around, door, place, pass, env } = await claude(t)
  const value = madeUp()
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  const going = run(env, pass.env.CLAUDE_CODE_SHELL_PREFIX!, [`echo begin; sleep .3; echo ${value}`])
  await until(() => going.out.includes('begin'))
  await door.close()
  const ran = await around(`echo ${value}; touch '${place}/done'`)
  assert.match(ran.all, /^\[Not shown: home base could not look for keys in this/)
  assert.ok(!ran.all.includes(value))
  assert.ok(existsSync(join(place, 'done')))
  await going.code
  assert.match(going.all, /^begin\n\[Not shown/)
  assert.ok(!going.all.includes(value))
})
test('the hooks: clean, stop, and not send', async (t) => {
  const { secrets, pass, place } = await claude(t)
  const value = madeUp()
  const hook = async (event: string, input: object, code = pass.env.HOME_BASE_KEYS_CODE) => {
    const { url } = (pass.settings.hooks[event]![0] as any).hooks[0]
    const answer = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${code}` }, body: JSON.stringify(input) })
    return { status: answer.status, body: await answer.json() as any }
  }
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  assert.deepEqual((await hook('PostToolUse', { tool_response: { file: { content: `a ${value}`, lines: 1 } } })).body.hookSpecificOutput.updatedToolOutput, { file: { content: 'a [hidden: github]', lines: 1 } })
  assert.deepEqual((await hook('PostToolUse', { tool_response: { file: 'nothing' } })).body, {})
  assert.equal((await hook('PostToolBatch', { tool_calls: [{ tool_response: `a ${value}` }] })).body.decision, 'block')
  assert.deepEqual((await hook('PostToolBatch', { tool_calls: [{ tool_response: 'a' }] })).body, {})
  assert.equal((await hook('UserPromptSubmit', { prompt: `use ${value}` })).body.decision, 'block')
  assert.equal((await hook('UserPromptSubmit', { prompt: 'hello' }, 'guess')).status, 403)

  // Only what Claude has not read yet stops it. A key that was already in the conversation is out, and stopping would only end the work.
  const kept = join(place, 'kept.jsonl')
  const result = { type: 'user', message: { content: [{ type: 'tool_result', content: `a ${value}` }] } }
  const write = (...entries: object[]) => writeFileSync(kept, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''))
  const says = (id: string, more = {}) => ({ type: 'assistant', message: { id, model: 'claude' }, ...more })
  write(says('1'), result)
  assert.equal((await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: kept })).body.decision, 'block')
  const other = { type: 'user', message: { content: [{ type: 'tool_result', content: 'b' }] } }
  write(says('1'), result, says('1'), other)
  assert.equal((await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: kept })).body.decision, 'block', 'one message with two tools is two lines')
  write(says('1'), result, { type: 'assistant', message: { id: '2', model: '<synthetic>' } }, says('3', { isApiErrorMessage: true }))
  assert.equal((await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: kept })).body.decision, 'block', 'words of Claude Code itself are no sign that Claude read it')
  write(says('1'), result, says('2'), { type: 'user', message: { content: 'x'.repeat(3e6) } })
  assert.deepEqual((await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: kept })).body, {})
  assert.deepEqual(await unsent(join(place, 'none')), [])

  // Written back into a file, the words in the place of a key would destroy it.
  const refused = (await hook('PreToolUse', { tool_input: { content: 'TOKEN=[hidden: github]' } })).body
  assert.equal(refused.hookSpecificOutput.permissionDecision, 'deny')
  for (const input of [{ content: 'TOKEN=[hidden: other]' }, { old_string: '[hidden: github]', new_string: 'a' }]) assert.deepEqual((await hook('PreToolUse', { tool_input: input })).body, {}, 'and says nothing about the rest')
  pass.end()
  assert.equal((await hook('PostToolUse', {})).status, 403, 'the code ends with its Claude')
})
test('a key in an answer that Claude has not read stops the next message, however it is written there', async (t) => {
  const { secrets, pass, place } = await claude(t)
  const value = madeUp(), kept = join(place, 'kept.jsonl')
  const hook = async (event: string, input: object) => {
    const { url } = (pass.settings.hooks[event]![0] as any).hooks[0]
    return (await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${pass.env.HOME_BASE_KEYS_CODE}` }, body: JSON.stringify(input) })).json() as any
  }
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  const cut = (by: string, size: number) => (key: string) => key.replace(new RegExp(`.{${size}}(?=.)`, 'g'), `$&${by}`)
  const written: Record<string, (key: string) => string> = {
    'as it is': (key) => key, 'in JSON': (key) => JSON.stringify({ key }),
    'folded after 8': cut('\n', 8), 'folded after 10, as Windows does': cut('\r\n', 10), 'folded after 15, further in': cut('\n    ', 15),
    'coloured halfway': (key) => `\x1b[01;31m\x1b[K${key.slice(0, 5)}\x1b[m\x1b[K${key.slice(5)}`, 'folded and coloured': (key) => `\x1b[31m${cut('\x1b[0m\n\x1b[31m', 9)(key)}\x1b[0m`,
  }
  /** Each way in which the answer of a tool can stand there. */
  const content: Record<string, (text: string) => unknown> = {
    'one text': (text) => text, 'parts': (text) => [{ type: 'text', text: 'first' }, { type: 'text', text }],
    'a resource': (text) => [{ type: 'resource', resource: { uri: 'a:b', text } }],
  }
  const says = (id: string) => ({ type: 'assistant', message: { id, model: 'claude' } })
  const next = (said: unknown, ...after: object[]) => {
    writeFileSync(kept, [says('1'), { type: 'user', message: { content: [{ type: 'tool_result', content: said }] } }, ...after].map((entry) => `${JSON.stringify(entry)}\n`).join(''))
    return hook('UserPromptSubmit', { prompt: 'hello', transcript_path: kept })
  }
  const other = madeUp()
  for (const [how, write] of Object.entries(written)) for (const [where, wrap] of Object.entries(content)) {
    const answer = `line one\nTOKEN=${write(value)}\nline two`
    assert.equal((await next(wrap(answer))).decision, 'block', `${how}, ${where}: goes along with the next message`)
    assert.equal((await hook('PostToolBatch', { tool_calls: [{ tool_response: wrap(answer) }] })).decision, 'block', `${how}, ${where}: read at once`)
    // No more than that: what Claude has read already, and what is no key of ours.
    assert.deepEqual(await next(wrap(answer), says('2')), {}, `${how}, ${where}: read already`)
    assert.deepEqual(await next(wrap(answer.replace(write(value), write(other)))), {}, `${how}, ${where}: not one of ours`)
  }
})
test('a key is not kept in a box that can be read, and the refusal does not repeat it', async (t) => {
  const { secrets, store } = await claude(t)
  const limits = { to: ['api.example.org'], runs: true, variable: 'TOKEN' }
  const [hex, mixed, other] = [`a${randomBytes(15).toString('hex')}`, `Q${randomBytes(12).toString('hex')}Z`, `b${randomBytes(15).toString('hex')}`]
  secrets.save('other', other, readLimits(limits))
  const boxes: Record<string, (key: string) => [string, object]> = {
    'the name': (key) => [key, limits], 'a longer name': (key) => [`my-${key}`, limits], 'a piece in the name': (key) => [key.slice(0, 14), limits],
    'what it is for': (key) => ['new', { ...limits, about: `the key ${key}` }], 'an address': (key) => ['new', { ...limits, to: [`${key}.example.org`] }],
    'the header': (key) => ['new', { ...limits, header: key }], 'before it': (key) => ['new', { ...limits, before: `Bearer ${key}` }], 'the variable': (key) => ['new', { ...limits, variable: key }],
  }
  for (const [box, fill] of Object.entries(boxes)) for (const [key, stands] of [[hex, hex], [hex, other], ...(box.includes('name') ? [] : [[mixed, mixed]])] as [string, string][]) {
    const [name, given] = fill(stands)
    for (const way of ['check', 'save'] as const) assert.throws(() => secrets[way](name, key, readLimits(given)), (error: Error) => /stands in "/.test(error.message) && !error.message.includes(stands.slice(0, 12)), `${box}, ${way}`)
  }
  // Too much for a box is refused, and not cut: half a key would stay in it, which nobody knows as one.
  for (const [box, most] of [['about', 200], ['before', 40], ['header', 60], ['variable', 60]] as const)
    assert.throws(() => secrets.save('new', hex, readLimits({ ...limits, [box]: `${'x'.repeat(most - 10)}${hex}` })), /At most \d+ signs/)
  assert.deepEqual(secrets.list().map(({ name }) => name), ['other'])
  // Addresses are kept in small letters, and another key can have stood in a box before it was a key.
  secrets.save('capitals', mixed, readLimits(limits))
  assert.throws(() => secrets.save('new', hex, readLimits({ ...limits, to: [`${mixed}.example.org`] })), /Addresses it may go to/)
  secrets.save('early', hex, readLimits({ ...limits, about: 'later Zx81kQ7r2LmN is a key' }))
  assert.throws(() => secrets.save('late', 'Zx81kQ7r2LmN', readLimits(limits)), /"What you use it for" of the key early/)
  for (const name of ['capitals', 'early']) secrets.delete(name)
  // Also when only something else about it changes.
  assert.throws(() => secrets.save('other', '', readLimits({ ...limits, about: other })), /stands in "/)
  secrets.save('other', '', readLimits({ ...limits, about: 'the other service' }))
  assert.equal(secrets.find('other')!.about, 'the other service')
  assert.ok(!JSON.stringify(store.db.prepare('SELECT name, limits FROM secrets').all()).includes(other))
})
test('a key in what goes to a helper is refused, and the sender hears why', async (t) => {
  const { secrets, pass, place } = await claude(t)
  const value = madeUp()
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  const { matcher, hooks } = pass.settings.hooks.PreToolUse![0] as any
  const before = async (tool: string, input: object) => {
    // Claude Code asks only for the tools that are named here.
    assert.match(tool, new RegExp(`^(${matcher})$`))
    return (await fetch(hooks[0].url, { method: 'POST', headers: { authorization: `Bearer ${pass.env.HOME_BASE_KEYS_CODE}` }, body: JSON.stringify({ tool_name: tool, tool_input: input }) })).json() as any
  }
  const ways: Record<string, (words: string) => [string, object]> = {
    'a message': (words) => ['SendMessage', { to: 'a1', summary: 'News', message: words }], 'its summary': (words) => ['SendMessage', { to: 'main', summary: words, message: 'x' }],
    'a message with parts': (words) => ['SendMessage', { to: 'a1', message: { type: 'answer', all: [{ words }] } }],
    'a task': (words) => ['Agent', { description: 'Look', prompt: words, run_in_background: true }], 'its title': (words) => ['Agent', { description: words, prompt: 'Look' }],
    'what a skill gets': (words) => ['Skill', { skill: 'look', args: words }], 'a script with helpers': (words) => ['Workflow', { script: `agent(${JSON.stringify(words)})` }],
  }
  for (const [how, way] of Object.entries(ways)) {
    for (const words of [`use ${value} now`, value.replace(/.{8}/g, '$&\n'), JSON.stringify({ key: value })]) {
      const { hookSpecificOutput: said } = await before(...way(words))
      assert.equal(said?.permissionDecision, 'deny', `${how}: ${words}`)
      assert.match(said.permissionDecisionReason, /^Not sent: .*key.*name/)
      assert.ok(!said.permissionDecisionReason.includes(value))
    }
    for (const words of ['use the key github', `one of theirs: ${madeUp()}`, 'it says [hidden: github]']) assert.deepEqual(await before(...way(words)), {}, `${how}: ${words}`)
  }
  const script = join(place, 'flow.js')
  writeFileSync(script, `agent('use ${value}')`)
  assert.equal((await before('Workflow', { scriptPath: script })).hookSpecificOutput?.permissionDecision, 'deny', 'a script in a file')
  writeFileSync(script, 'agent("use the key github")')
  assert.deepEqual(await before('Workflow', { scriptPath: script }), {})
  for (const scriptPath of [join(place, 'none.js'), '/dev/zero']) assert.match((await before('Workflow', { scriptPath })).hookSpecificOutput?.permissionDecisionReason, /could not read this script/, scriptPath)
})
test('no script for helpers starts while a saved one has a key in it', async (t) => {
  const { secrets, pass, place } = await claude(t)
  const value = madeUp()
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  const [project, other] = [join(place, 'work', 'project'), join(place, 'other')]
  for (const folder of [join(project, 'src'), other]) mkdirSync(folder, { recursive: true })
  const { hooks } = pass.settings.hooks.PreToolUse![0] as any
  const ask = async (event: string, input: object) => (await fetch(hooks[0].url.replace(/before$/, event), { method: 'POST', headers: { authorization: `Bearer ${pass.env.HOME_BASE_KEYS_CODE}` }, body: JSON.stringify(input) })).json() as any
  await ask('prompt', { prompt: 'hello', cwd: join(project, 'src') })
  const start = (cwd: string) => ask('before', { tool_name: 'Workflow', tool_input: { name: 'any' }, cwd })
  assert.deepEqual(await start(project), {}, 'nothing saved')
  for (const folder of [join(place, '.claude'), join(project, '.claude'), join(place, 'work', '.claude')]) {
    const file = join(folder, 'workflows', 'one.js')
    mkdirSync(join(folder, 'workflows'), { recursive: true })
    writeFileSync(file, 'agent("use the key github")')
    assert.deepEqual(await start(project), {}, `${folder}: no key`)
    writeFileSync(file, `agent('use ${value}')`)
    for (const cwd of [project, other]) {
      const { hookSpecificOutput: said } = await start(cwd)
      assert.equal(said?.permissionDecision, 'deny', `${folder}, from ${cwd}`)
      assert.ok(said.permissionDecisionReason.includes(file) && !said.permissionDecisionReason.includes(value))
    }
    assert.deepEqual(await ask('before', { tool_name: 'Agent', tool_input: { prompt: 'look' }, cwd: project }), {}, 'only scripts')
    rmSync(file)
  }
})
test('a helper with a key in its report hears it, and nothing is said about any other', async (t) => {
  const { secrets, pass } = await claude(t)
  const value = madeUp()
  secrets.save('github', value, readLimits({ runs: true, variable: 'GH_TOKEN' }))
  const ask = async (event: string, input: object) => {
    const { matcher, hooks: [{ url }] } = pass.settings.hooks[event]![0] as any
    if (event === 'PreToolUse') assert.match((input as any).tool_name, new RegExp(`^(${matcher})$`))
    return (await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${pass.env.HOME_BASE_KEYS_CODE}` }, body: JSON.stringify(input) })).json() as any
  }
  const stopped = await ask('SubagentStop', { agent_id: 'a', last_assistant_message: `it is ${value}` })
  assert.equal(stopped.decision, 'block')
  assert.match(stopped.reason, /not handed over.*\(github\)/)
  assert.ok(!stopped.reason.includes(value))
  for (const last_assistant_message of ['it is the key github', undefined]) assert.deepEqual(await ask('SubagentStop', { last_assistant_message }), {})
  for (const [tool_name, way] of [['SubagentHandback', (message: string) => ({ message })], ['StructuredOutput', (text: string) => ({ all: [{ text }] })]] as const) {
    assert.equal((await ask('PreToolUse', { tool_name, tool_input: way(value) })).hookSpecificOutput?.permissionDecision, 'deny', tool_name)
    assert.deepEqual(await ask('PreToolUse', { tool_name, tool_input: way('the key github') }), {}, tool_name)
  }
  // One that never takes it out does not go on for ever, and one that did begins anew.
  const again = async (agent_id: string, last_assistant_message: string) => (await ask('SubagentStop', { agent_id, last_assistant_message })).decision
  const heard = []
  for (let i = 0; i < 9; i++) heard.push(await again('stubborn', value))
  assert.deepEqual(heard, [...Array(8).fill('block'), undefined])
  assert.deepEqual([await again('b', value), await again('b', 'clean'), await again('b', value)], ['block', undefined, 'block'])
})
test('every Claude with tools gets it, and what belongs to home base stays out of the rest', async (t) => {
  const { home, browser } = await setUpHome(t, { chat: true })
  const { ChatPage } = await import('./chat-page.ts')
  const page = await ChatPage.open(browser)
  page.say('hello')
  await until(() => home.starts().length > 0)
  const { args, env } = home.starts()[0]
  const settings = JSON.parse(args[args.indexOf('--settings') + 1])
  assert.deepEqual(Object.keys(settings.hooks), ['PreToolUse', 'PostToolUse', 'PostToolBatch', 'SubagentStop', 'UserPromptSubmit'])
  assert.equal(settings.env.CLAUDE_CODE_SHELL_PREFIX, env.CLAUDE_CODE_SHELL_PREFIX)
  assert.ok(!args.join(' ').includes(env.HOME_BASE_KEYS_CODE), 'its code is not where others can see it')
  assert.match(args[args.indexOf('--append-system-prompt') + 1], /secrets list/)
})
test('Claude asks for a key: a card, and a message once it is saved', async (t) => {
  const { home, browser } = await setUpHome(t, { chat: true })
  const { ChatPage } = await import('./chat-page.ts')
  const page = await ChatPage.open(browser)
  page.say('hello')
  await until(() => page.texts('claude').length)
  await page.rest()
  const ask = async (...args: string[]) => { const ran = run(home.starts()[0].env, 'secrets', ['ask', ...args]); await ran.code; return ran.all }
  assert.match(await ask('hetzner', '--for', 'to list your servers'), /now sees a card/)
  await ask('hetzner', '--for', 'to list them')
  assert.deepEqual(page.all('key').map(({ name, about, state }) => [name, about, state]), [['hetzner', 'to list them', 'open']], 'one card for one key')
  home.secrets.save('hetzner', madeUp(), readLimits({ to: ['api.example.org'] }))
  await until(() => page.texts('user').at(-1) === 'The key hetzner is saved now.')
  await page.rest()
  assert.equal(page.all('key')[0].state, 'done')
  assert.match(await ask('hetzner'), /there already/)

  // One that home base does not have, but that looks like one.
  const text = `use ${'gh'}${`p_${madeUp().slice(0, 36)}`}`
  page.say(text)
  assert.equal((await until(() => page.messages.find(({ type }) => type === 'refused'))).sure, true)
  assert.ok(!page.texts('user').includes(text))
  page.tell({ type: 'say', conversation: page.conversation, id: crypto.randomUUID(), text, sure: true })
  await until(() => page.texts('user').includes(text))
})
