import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import pg from 'pg'
import { Hider } from '../src/hiding.ts'
import { Keeper, OWNER } from '../src/keeper.ts'
import { Knowledge, type Connection } from '../src/knowledge.ts'
import { Postgres } from '../src/postgres.ts'
import { Door } from '../src/door.ts'
import { readLimits, Secrets } from '../src/secrets.ts'
import { Store } from '../src/store.ts'
import { askLink, cli } from './cli.ts'
import { database, family, PROGRAMS, straight } from './databases.ts'
import { Browser, SoftPasskey, tempFolder } from './helpers.ts'

test('nothing is saved with a key of the person in it, whichever way it comes', async (t) => {
  const { keeper, login, folder, open } = await database(t, 'Owner', true)
  const key = `a'B"c${'9xK2mQ7'.repeat(3)}\\n`
  const hider = new Hider([{ name: 'hetzner', value: key }])
  const mine = new Knowledge(login, (value) => hider.where(value))
  t.after(() => mine.close())
  /** From before there was a check. */
  const before = open(login)
  const refused = (work: Promise<unknown>, place: RegExp, how: string) => assert.rejects(work, (error: Error) => /"hetzner"/.test(error.message) && place.test(error.message) && !hider.finds(error.message), how)
  const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`
  for (const where of ['own', 'shared'] as const) {
    const { ids: [list] } = await mine.save(where, [{ kind: 'list', title: 'Groceries' }, { kind: 'note', title: 'Server', text: 'use the key hetzner' }], '')
    await refused(mine.save(where, [{ kind: 'note', title: key }], ''), /in title/, 'title')
    await refused(mine.save(where, [{ kind: 'note', title: 'x' }, { kind: 'note', title: 'x', text: JSON.stringify({ key }) }], ''), /in 2 text/, 'text')
    await refused(mine.save(where, [{ id: list!, parts: [{ kind: 'entry', title: 'x' }, { kind: 'entry', title: 'x', data: { for: key } }] }], ''), /parts 2 data for/, 'part')
    await refused(mine.save(where, [{ kind: 'note', title: 'x', links: [{ to: list!, word: key }] }], ''), /links 1 word/, 'link')
    await refused(mine.save(where, [{ kind: 'note', title: 'x', data: { [key]: 1 } }], ''), /name of a field/, 'field')
    await refused(mine.save(where, [{ kind: 'page', title: 'x', text: `<p>${encodeURIComponent(key)}` }], ''), /in text/, 'page')
    await refused(mine.sql(where, `insert into item (kind, title) values ('note', ${quoted(key)})`, ''), /the SQL/, 'sql')
    await refused(mine.sql(where, `insert into item (kind, title) values ('note', ${quoted(key.slice(0, 9))} || ${quoted(key.slice(9, 18))} || ${quoted(key.slice(18))})`, ''), /item \d+ title/, 'sql that puts it together')
    await assert.rejects(mine.sql(where, `insert into item (kind, title) values ('note', 'x'); commit; begin; select 1`, ''))
    assert.equal((await mine.items(where, {}, null)).length, 2, 'nothing came')

    const { ids: [old] } = await before.save(where, [{ kind: 'note', title: 'old', text: key }], '')
    await mine.save(where, [{ id: old!, title: 'older' }], '')
    await mine.save(where, [{ id: old!, text: 'gone' }], '')
    await refused(mine.undo(where, (await mine.history(where))[0].action, ''), /item \d+ text/, 'undo')
    const backup = await keeper.backUp(join(folder, `backup-${where}`))
    const back = () => keeper.restore(backup, where, (value) => hider.where(value))
    if (where === 'own') assert.deepEqual(await back(), ['"hetzner" in the history'])
    else {
      await assert.rejects(back(), /Nothing was changed.*"hetzner".*new key/)
      assert.equal((await mine.items(where, {}, null)).length, 3)
      assert.deepEqual(await keeper.restore(backup, where), [])
    }
  }
  const blind = new Knowledge(login, () => { throw new Error('cannot look') })
  t.after(() => blind.close())
  await assert.rejects(blind.save('own', [{ kind: 'note', title: 'x' }], ''), /cannot look/)
  assert.equal((await blind.items('own', {}, null)).length, 3)
})
test('knowledge: saving, linking, finding, removing and undoing', async (t) => {
  const { open, login, folder } = await database(t, 'Owner', false)
  const mine = open(login)
  const { ids: [anna] } = await mine.save('own', [{ kind: 'person', title: 'Anna Example' }], 'claude')
  const { ids: [lasagne] } = await mine.save('own', [{
    kind: 'recipe', title: 'Lasagne', text: 'Bake it.', data: { servings: 4 }, links: [{ to: anna!, word: 'liked by' }],
    parts: [{ kind: 'ingredient', title: 'milk', data: { amount: 1, unit: 'l' } }, { kind: 'ingredient', title: 'lasagne sheets' }],
  }], 'claude')
  const [found, ...more] = await mine.find('own', ['lasagne', 'milk'])
  assert.equal(more.length, 0)
  assert.deepEqual(found.parts.map(({ title }: any) => title), ['milk', 'lasagne sheets'])
  assert.deepEqual(found.links, [{ id: anna, kind: 'person', title: 'Anna Example', word: 'liked by', to: true }])

  await mine.remove('own', [lasagne!], 'claude')
  assert.equal((await mine.items('own', {}, null)).length, 1)
  const [last] = await mine.history('own')
  assert.deepEqual([last.changes, last.who], [4, 'Owner'])
  await mine.undo('own', last.action, 'claude')
  assert.deepEqual((await mine.find('own', ['lasagne', 'milk']))[0].links, found.links)
  assert.equal((await mine.items('own', { part_of: lasagne }, null)).length, 2)

  await assert.rejects(mine.save('own', [{ kind: 'recipe', title: 'x', data: { colour: 'red' } }], ''), /A recipe has no field "colour". It has: minutes, servings/)
  await assert.rejects(mine.save('own', [{ kind: 'recipe', title: 'x', colour: 'red' } as any], ''), /no "colour"/)
  await assert.rejects(mine.save('own', [{ kind: 'boat', title: 'x' }], ''), /no such kind/)
  await assert.rejects(mine.save('own', [{ kind: 'page', title: 'x', text: '<button onclick="go()">' }], ''), /addEventListener/)
  assert.equal((await mine.items('own', {}, null)).length, 4)
  // Plain SQL is in the history too, with only what changed.
  await mine.sql('own', `update item set title = 'whole milk' where title = 'milk'`, 'claude')
  assert.match((await mine.history('own'))[0].what, /changed whole milk/)
  assert.deepEqual((await mine.sql('own', 'select before from change order by id desc limit 1', ''))[0].before, { id: 3, title: 'milk' })
  await assert.rejects(mine.find('shared', []), /Nothing is shared with you/)
  assert.equal(statSync(join(folder, 'postgres')).mode & 0o777, 0o700)
})

test('knowledge: two people change different fields, and what is sent twice is there once', async (t) => {
  const { owner, anna } = await family(t)
  const { ids: [list] } = await owner.save('shared', [{ kind: 'list', title: 'Groceries', parts: [{ kind: 'entry', title: 'milk', data: { amount: 1 } }] }], '')
  const [milk] = await owner.items('shared', { part_of: list }, null)
  await Promise.all([owner.save('shared', [{ id: milk!.id, data: { done: true } }], 'page'), anna.save('shared', [{ id: milk!.id, data: { amount: 2 } }], 'page')])
  assert.deepEqual((await owner.items('shared', { id: milk!.id }, null))[0]!.data, { done: true, amount: 2 })
  // Undoing one of them leaves the other.
  const [action] = (await owner.history('shared')).filter(({ who }) => who === 'Owner')
  await anna.undo('shared', action.action, '')
  assert.deepEqual((await owner.items('shared', { id: milk!.id }, null))[0]!.data, { amount: 2 })

  const bread = { kind: 'entry', title: 'bread', part_of: list!, source: 'page:1' }
  const twice = await Promise.all([owner.save('shared', [bread], ''), owner.save('shared', [bread], '')])
  assert.deepEqual(twice[0], twice[1])
  await anna.save('shared', [{ id: 'page:1', data: { done: true } }], '')
  const all = await owner.items('shared', { part_of: list }, null)
  assert.deepEqual(all.map(({ title, by }) => [title, by]), [['milk', 'Anna'], ['bread', 'Anna']])
})

test('knowledge: a member gets into nothing but the shared database, and can make nothing there', async (t) => {
  const { owner, anna, keeper, shared } = await family(t)
  await owner.save('own', [{ kind: 'note', title: 'secret' }], '')
  const into = (name: string, login = shared) => new pg.Client({ host: login.socket, user: login.user, password: login.password, database: name })
  const closed = async () => { for (const name of ['own', 'postgres', 'template1']) await assert.rejects(into(name).connect(), /permission denied/, name) }
  await closed()
  await assert.rejects(into('postgres', { ...shared, user: 'home_base' }).connect(), /password authentication failed/)
  await anna.save('shared', [{ kind: 'note', title: 'hello' }], '')
  for (const sql of ['create table x ()', 'create temp table x ()', 'alter table item add x int', 'alter table item add check (true)', 'drop table item', 'truncate item cascade', 'drop trigger keep_change on item', 'delete from change', `update change set who = 'x'`,
    `insert into change (what) values ('item')`, `insert into kind values ('boat')`, `update member set name = 'Owner'`, `select lo_create(0)`, `select lo_from_bytea(0, 'x')`, 'create function x() returns int language sql as $$ select 1 $$', 'create type x as enum ()',
    `set session_replication_role = replica`, `copy item to program 'cat'`, `alter table item disable trigger all`, 'create schema x', 'set role structure', 'set role keeper', `select pg_read_file('/etc/passwd')`, 'create extension pg_trgm'])
    await assert.rejects(anna.sql('shared', sql, ''), /permission denied|must be owner|must be superuser/, sql)
  await assert.rejects(straight(shared, `set local work_mem = '2GB'; select count(*) from (select repeat('x', 1000) || g from generate_series(1, 3000000) g order by 1) x`), /out of memory/i)
  assert.equal((await anna.find('shared', ['hello'])).length, 1)
  // Whoever has this home base may add a kind.
  await owner.sql('shared', `insert into kind values ('boat')`, '')
  // Nobody can say they are another.
  await anna.sql('shared', `update item set changed_by = 'me'`, '')
  assert.equal((await owner.items('shared', {}, null))[0]!.by, 'Anna')

  const backup = await keeper.backUp(join((await database(t, 'x', false)).folder, 'b'))
  await keeper.restore(backup, 'shared')
  await keeper.restore(backup, 'own')
  await closed()
  await keeper.shutOut(shared.user)
  await assert.rejects(anna.find('shared', []), /Nothing is shared with you/)
  assert.equal((await owner.find('shared', ['hello'])).length, 1)
  // In again gets another login: it can be another Anna.
  const other = await keeper.letIn('anna', 'Anna')
  assert.notEqual(other.user, shared.user)
  // Who is in already gets a new password, and an old copy of it is worth nothing.
  const again = await keeper.letIn('anna', 'Anna')
  assert.equal(again.user, other.user)
  await assert.rejects(into('shared', other).connect(), /password authentication failed/)
  const back = into('shared', again)
  await back.connect()
  await back.end()
})

test('knowledge: a change that someone leaves half done does not keep others waiting long', async (t) => {
  const { owner, anna, keeper, shared } = await family(t)
  const { ids: [id] } = await owner.save('shared', [{ kind: 'note', title: 'a' }], '')
  const slow = new pg.Client({ host: shared.socket, ...shared })
  slow.on('error', () => {})
  await slow.connect()
  await slow.query('begin; set idle_in_transaction_session_timeout = 0; set statement_timeout = 0')
  await slow.query(`update item set title = 'b'`)
  // It looks busy.
  slow.query('select pg_sleep(1000)').catch(() => {})
  await assert.rejects(owner.save('shared', [{ id: id!, title: 'c' }], ''), /lock timeout/)
  await keeper.endTooLong(0)
  await owner.save('shared', [{ id: id!, title: 'c' }], '')
  assert.equal((await anna.items('shared', {}, null))[0]!.title, 'c')
})

test('knowledge: a backup comes back whole, and the last 14 are kept', async (t) => {
  const { folder, owner, anna, keeper } = await family(t)
  await owner.save('shared', [{ kind: 'list', title: 'Groceries', parts: [{ kind: 'entry', title: 'milk' }] }], '')
  const backup = await keeper.backUp(join(folder, 'backups'))
  await owner.sql('shared', 'delete from item', '')
  await owner.save('shared', [{ kind: 'note', title: 'later' }], '')
  await keeper.restore(backup, 'shared')
  assert.deepEqual((await anna.items('shared', {}, null)).map(({ title }) => title), ['Groceries', 'milk'])
  // Numbers go on where they were, the history came along, and it goes on.
  await anna.save('shared', [{ kind: 'note', title: 'new' }], '')
  assert.deepEqual((await anna.history('shared')).map(({ what }) => what), ['added new', 'added Groceries, added milk'])
  await assert.rejects(anna.sql('shared', 'create table x ()', ''), /permission denied/)
  await assert.rejects(keeper.restore(join(folder, 'nothing'), 'shared'), /no backup/)
  for (let day = 1; day < 20; day++) await keeper.backUp(join(folder, 'many'), new Date(Date.UTC(2030, 0, day)))
  assert.equal(readdirSync(join(folder, 'many')).length, 14)
  await keeper.tidy(0)
  assert.equal(await owner.latest('shared'), 0)
})

test('knowledge: the command that Claude has, while home base runs, and again after a restart', async (t) => {
  const folder = join(tempFolder(t), 'data')
  mkdirSync(folder, { mode: 0o700 })
  symlinkSync(PROGRAMS, join(folder, 'postgres-programs'))
  // As getting them leaves it: they were looked for today.
  mkdirSync(join(folder, 'postgres'), { mode: 0o700 })
  writeFileSync(join(folder, 'postgres/looked'), new Date().toISOString())
  const said = async (args: string) => { const one = cli(t, folder, args); await one.ended; return one.output() }
  assert.match(await said('knowledge find'), /not on/)
  await said('knowledge on')
  const first = cli(t, folder, 'start', { terminal: true })
  await first.sees(/is running at/)
  const saved = async () => { for (;;) { const now = await said('knowledge find --shared milk'); if (now.startsWith('[')) return JSON.parse(now) } }
  await saved()
  assert.deepEqual(JSON.parse(await said('knowledge save --shared {"kind":"list","title":"Groceries","parts":[{"kind":"entry","title":"milk"}]}')), { ids: [1] })
  assert.match(await said('health'), /ok +Knowledge/)
  assert.match(await said('knowledge save {"kind":"boat","title":"x"}'), /no such kind/)
  const page = new URL('../plugin/skills/knowledge/examples/groceries.html', import.meta.url).pathname
  assert.match(await said(`knowledge page ${page} --shared`), /"address":"http:\/\/localhost:\d+\/page#shared-3"/)
  // By hand: its folder and nothing else. And what came after it is in the one that Ctrl+C makes, which goes to Postgres too.
  const byHand = (await said('knowledge backup')).split('\n')
  assert.deepEqual(byHand, [join(folder, 'knowledge-backups', readdirSync(join(folder, 'knowledge-backups')).sort().at(-1)!), ''])
  await said('knowledge save {"kind":"note","title":"late"}')
  first.child.stdin!.write('\x03')
  await first.ended
  assert.ok(!existsSync(join(folder, 'postgres/data/postmaster.pid')), 'Postgres has stopped')
  const last = join(folder, 'knowledge-backups', readdirSync(join(folder, 'knowledge-backups')).sort().at(-1)!)
  assert.match(await said('knowledge find'), /Home base is not running/)
  assert.match(await said('knowledge backup'), /not running/)
  const second = cli(t, folder, 'start')
  await second.sees(/is running at/)
  assert.equal((await saved()).length, 2)
  await said('knowledge remove 1')
  assert.match(await said(`knowledge restore ${last} own`), /restored/)
  assert.match(await said('knowledge find late'), /"late"/)
  second.child.kill('SIGTERM')
  await second.ended
})

test('nothing is saved with a key in it by the command, of Claude or of the person, nor by a page', async (t) => {
  const folder = join(tempFolder(t), 'data')
  const withKey = (at: string, name: string) => {
    const [store, key] = [new Store(at), `K9${name}${randomUUID()}`]
    const secrets = new Secrets(store)
    secrets.save(name, key, readLimits({ to: [], runs: true, variable: 'TOKEN' }))
    return { store, secrets, key }
  }
  const one = withKey(folder, 'hetzner')
  one.store.close()
  symlinkSync(PROGRAMS, join(folder, 'postgres-programs'))
  mkdirSync(join(folder, 'postgres'), { mode: 0o700 })
  writeFileSync(join(folder, 'postgres/looked'), new Date().toISOString())
  const said = async (args: string, more = {}) => { const ran = cli(t, folder, args, { more }); await ran.ended; return ran.output() }
  const note = (title: string) => `knowledge save {"kind":"note","title":"${title}"}`
  const refused = (answer: string, key: string, name: string) => assert.ok(new RegExp(`the key "${name}" of the person`).test(answer) && !answer.includes(key.slice(0, 12)), answer.replaceAll(key, 'THE KEY'))
  await said('knowledge on')
  const running = cli(t, folder, 'start')
  await running.sees(/is running at/)
  while (!(await said('knowledge find')).startsWith('[')) { /* its database is being made */ }
  refused(await said(note(one.key)), one.key, 'hetzner')

  // Of a Claude: home base itself looks. This one has another key, so that it shows who did.
  const two = withKey(join(tempFolder(t), 'other'), 'github')
  const door = await Door.open(two.secrets)
  t.after(async () => { await door.close(); two.store.close() })
  const { env } = door.pass({ PATH: process.env.PATH, HOME: folder })
  const claude = { HOME_BASE_KEYS: env.HOME_BASE_KEYS!, HOME_BASE_KEYS_CODE: env.HOME_BASE_KEYS_CODE! }
  refused(await said(note(two.key), claude), two.key, 'github')
  assert.match(await said(note('fine'), claude), /"ids"/)
  assert.match(await said(note('blind'), { ...claude, HOME_BASE_KEYS_CODE: 'made-up' }), /could not look for keys/)

  // A page of the person.
  const { ids: [id] } = JSON.parse(await said('knowledge save {"kind":"page","title":"Notes","text":"<p>notes</p>","data":{"uses":{"note":"change"}}}'))
  const link = await askLink(t, folder, running)
  const { host, origin } = new URL(link)
  const browser = new Browser({ site: { host, origin } } as any)
  assert.equal((await browser.setUp(link.split('setup=')[1]!, new SoftPasskey())).status, 200)
  const save = (title: string) => browser.post('/api/pages/save', { page: { where: 'own', id }, items: [{ kind: 'note', title }] })
  const answer = await save(one.key)
  assert.equal(answer.status, 400)
  refused(answer.body.error, one.key, 'hetzner')
  assert.equal((await save('by the page')).status, 200)

  // From before there was a check, in a backup: what is shared stays out, and of their own it is said.
  const login = JSON.parse(readFileSync(join(folder, 'postgres/login'), 'utf8'))
  for (const where of ['own', 'shared']) await straight(login[where], `insert into item (kind, title) values ('note', '${one.key}')`)
  const backup = (await said('knowledge backup')).trim()
  for (const where of ['own', 'shared']) await straight(login[where], `delete from item where title = '${one.key}'`)
  const back = await Promise.all(['shared', 'own'].map((where) => said(`knowledge restore ${backup} ${where}`)))
  assert.match(back[0]!, /Nothing was changed[^]*"hetzner"/)
  assert.match(back[1]!, /restored[^]*hetzner[^]*in the history/)
  assert.ok(!back.join().includes(one.key))
  assert.equal(JSON.parse(await said('knowledge find --shared')).length, 0)
  assert.deepEqual(JSON.parse(await said('knowledge find')).map(({ title }: any) => title).filter((title: string) => title !== one.key).sort(), ['Notes', 'by the page', 'fine'])
  running.child.kill('SIGTERM')
  await running.ended
})

test('a backup with more in it than home base takes at once is put back by Claude, and a key at its end is still found', async (t) => {
  const { login, folder, open } = await database(t, 'Owner', false)
  symlinkSync(PROGRAMS, join(folder, 'postgres-programs'))
  const store = new Store(folder)
  const [secrets, key] = [new Secrets(store), `K9${randomUUID()}`]
  secrets.save('hetzner', key, readLimits({ to: [], runs: true, variable: 'TOKEN' }))
  const door = await Door.open(secrets)
  t.after(async () => { await door.close(); store.close() })
  const { env } = door.pass({ PATH: process.env.PATH, HOME: folder })
  const said = async (args: string) => { const ran = cli(t, folder, args, { more: { HOME_BASE_KEYS: env.HOME_BASE_KEYS!, HOME_BASE_KEYS_CODE: env.HOME_BASE_KEYS_CODE! } }); await ran.ended; return ran.output().trim() }
  writeFileSync(join(folder, 'postgres/login'), JSON.stringify(login))
  // More rows than are looked through in one go, and then 78 MB of history in one go, where the door takes 64.
  await straight(login.own, `insert into item (kind, title) select 'note', 's' || g from generate_series(1, 100) g`)
  await straight(login.own, `insert into item (kind, title, text) select 'note', 'n' || g, repeat('漢字かなの庭の薔薇', 32000) from generate_series(1, 30) g`)
  await straight(login.own, `update item set text = text || '.' where id > 100`)
  const clean = await said('knowledge backup')
  await straight(login.own, `insert into item (kind, title) values ('note', '${key}')`)
  const withKey = await said('knowledge backup')
  assert.equal(await said(`knowledge restore ${clean} own`), '{"restored":"own"}')
  assert.equal(await open(login).count('own', 'note'), 130)
  const back = await said(`knowledge restore ${withKey} own`)
  assert.match(back, /^{"restored":"own","keys":"Keys of the person stand in it: \\"hetzner\\" in item 131, title; \\"hetzner\\" in the history\. /)
  assert.ok(!back.includes(key))
  assert.equal(await open(login).count('own', 'note'), 131)
})

test('knowledge: newer programs that do not run make place for the ones from before', async (t) => {
  const folder = tempFolder(t)
  const programs = join(folder, 'programs')
  cpSync(PROGRAMS, programs, { recursive: true, verbatimSymlinks: true })
  mkdirSync(join(folder, 'programs.next/bin'), { recursive: true })
  writeFileSync(join(folder, 'programs.next/bin/postgres'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  writeFileSync(join(folder, 'programs.next/packages.txt'), 'postgresql-18=18.99\n')
  const postgres = new Postgres(join(folder, 'data'), programs)
  assert.match((await postgres.start())!, /Postgres 18\.99 does not run here/)
  assert.notEqual(postgres.version(), '18.99')
  await postgres.stop()
  assert.equal(await postgres.start(), null)
  await postgres.stop()
})

test('knowledge: a restore that was cut off never leaves an empty database in the place of the data', async (t) => {
  const { keeper, postgres, login, open } = await database(t, 'Owner', false)
  const mine = open(login)
  await mine.save('own', [{ kind: 'note', title: 'keep me' }], '')
  const as = async (sql: string) => {
    const client = new pg.Client({ host: postgres.socket, user: 'home_base', password: postgres.password, database: 'postgres' })
    await client.connect()
    try { await client.query(sql) } finally { await client.end() }
  }
  // Closed, and cut off right before the two changed places.
  await as('alter database own allow_connections false')
  await as(`select pg_terminate_backend(pid) from pg_stat_activity where datname = 'own'`)
  await keeper.prepare('Owner')
  assert.equal((await mine.find('own', ['keep'])).length, 1)
  await as(`select pg_terminate_backend(pid) from pg_stat_activity where datname = 'own'`)
  await as('alter database own rename to own_old')
  await assert.rejects(keeper.prepare('Owner'), /"own" is gone, but "own_old" is there/)
})

test('knowledge: what the owner kept as shared moves to a Postgres apart, also twice, and an undo takes back one action', async (t) => {
  const { login, open, keeper: mine, folder } = await database(t, 'Owner', true)
  const owner = open(login)
  for (const title of ['Groceries', 'Chores', 'Trips']) await owner.save('shared', [{ kind: 'list', title }], '')
  const file = join(folder, 'shared.dump')
  await mine.dump('shared', file)
  const apart = async () => {
    const postgres = new Postgres(tempFolder(t), PROGRAMS)
    await postgres.start()
    t.after(() => postgres.stop())
    const keeper = new Keeper(postgres)
    await keeper.prepareShared()
    const use = (connection: Connection) => { const one = new Knowledge({ own: connection, shared: connection }); t.after(() => one.close()); return one }
    return { postgres, keeper, use }
  }
  const { postgres, keeper, use } = await apart()
  await keeper.take(file)
  await keeper.take(file)
  const [first, second] = [await keeper.letIn(OWNER, 'Owner'), await keeper.letIn('c000001', 'Anna')]
  const [there, annas] = [use(first), use(second)]
  assert.deepEqual((await there.items('shared', {}, null)).map(({ title, by }) => [title, by]), [['Groceries', 'Owner'], ['Chores', 'Owner'], ['Trips', 'Owner']])
  await there.sql('shared', `insert into kind values ('boat')`, '')
  await assert.rejects(annas.sql('shared', `insert into kind values ('car')`, ''), /permission denied/)
  await assert.rejects(keeper.take(file), /let in already/)
  // Even when a new action gets the number that an old one had where it came from.
  const numbers = new Set((await there.history('shared')).map(({ action }) => action))
  assert.equal(numbers.size, 4)
  await there.undo('shared', (await there.history('shared')).at(-1).action, '')
  assert.deepEqual((await there.items('shared', {}, null)).map(({ title }) => title), ['Chores', 'Trips'])
  await annas.save('shared', [{ kind: 'note', title: 'from Anna' }], '')

  // On another server, where the second login is of somebody else.
  const backup = await keeper.backUp(join(folder, 'b'))
  const other = await apart()
  const [, bob] = [await other.keeper.letIn(OWNER, 'Owner'), await other.keeper.letIn('c000002', 'Bob')]
  assert.equal(bob.user, second.user)
  await other.keeper.restore(backup, 'shared')
  assert.deepEqual((await other.use(bob).find('shared', ['from'])).map(({ title }) => title), ['from Anna'])
  assert.equal((await other.use(bob).items('shared', { kind: 'note' }, null))[0]!.by, 'Anna (from elsewhere)')
  // Nothing is left of the login that read it in.
  const root = new pg.Client({ host: postgres.socket, user: 'home_base', password: postgres.password, database: 'postgres' })
  await root.connect()
  assert.equal((await root.query(`select from pg_roles where rolname ~ 'loader'`)).rowCount, 0)
  await root.end()
})

test('knowledge: backups that failed do not push out the good ones', async (t) => {
  const { keeper, folder } = await database(t, 'Owner', false)
  const to = join(folder, 'many')
  await keeper.backUp(to, new Date(Date.UTC(2030, 0, 1)))
  for (let hour = 0; hour < 20; hour++) mkdirSync(join(to, `2030-01-02T${10 + hour}0000.new`))
  await keeper.backUp(to, new Date(Date.UTC(2030, 0, 3)))
  assert.equal(readdirSync(to).filter((name) => !name.endsWith('.new')).length, 2)
})

test('knowledge: many backups by hand do not push out those of other days', async (t) => {
  const { keeper, folder } = await database(t, 'Owner', false)
  const to = join(folder, 'many')
  for (let day = 1; day <= 3; day++) for (let second = 0; second < 6; second++) await keeper.backUp(to, new Date(Date.UTC(2030, 0, day, 12, 0, 0, second)))
  const days = readdirSync(to).sort().map((name) => name.slice(0, 10))
  assert.deepEqual(days, ['2030-01-01', '2030-01-02', ...Array(6).fill('2030-01-03')])
  await assert.rejects(keeper.backUp(to, new Date(Date.UTC(2030, 0, 3, 12, 0, 0, 5))), /this very moment/)
})

/** Whether somebody gets into the shared data with this login, and what it says if not. */
const gets = async (connection: Connection): Promise<string> => {
  const { socket, ...login } = connection
  const client = new pg.Client({ host: socket, ...login })
  client.on('error', () => {})
  try { await client.connect(); return `${(await client.query('select count(*)::int as n from item')).rows[0].n} items` } catch (error) { return `no: ${(error as Error).message}` } finally { await client.end().catch(() => {}) }
}
test('knowledge: shut out stays shut out: after a backup from before is put back, once and twice, and after a restart', async (t) => {
  const { folder, owner, keeper, postgres, shared: annas } = await family(t)
  const bobs = await keeper.letIn('bob', 'Bob')
  await owner.save('shared', [{ kind: 'note', title: 'one' }], '')
  const before = await keeper.backUp(join(folder, 'backups'))
  assert.equal(await gets(annas), '1 items')
  await keeper.shutOut(annas.user)
  assert.match(await gets(annas), /^no/)
  for (let i = 0; i < 2; i++) {
    await keeper.restore(before, 'shared')
    assert.match(await gets(annas), /^no/, 'Anna gets in again')
    assert.equal(await gets(bobs), '1 items')
    assert.deepEqual((await keeper.members()).filter((one) => one.in).map(({ login }) => login), [bobs.user])
  }
  await postgres.stop(); await postgres.start(); await keeper.prepare('Owner', { shared: true })
  assert.match(await gets(annas), /^no/)
  // Let in again she is somebody new, and what she had before stays worth nothing.
  const again = await keeper.letIn('anna', 'Anna')
  assert.notEqual(again.user, annas.user)
  assert.equal(await gets(again), '1 items')
  assert.match(await gets(annas), /^no/)
})
test('knowledge: undo with a link of somebody else: that stays, and it says whose it is', async (t) => {
  const { owner, anna } = await family(t)
  const last = async () => (await owner.history('shared'))[0].action
  const { ids: [x] } = await owner.save('shared', [{ kind: 'note', title: 'X' }], '')
  const added = await last()
  await anna.save('shared', [{ kind: 'recipe', title: 'Soup', links: [{ to: x!, word: 'about' }] }], '')
  await owner.remove('shared', [x!], '')
  await owner.undo('shared', await last(), '')
  const said = JSON.stringify(await owner.undo('shared', added, ''))
  assert.deepEqual((await owner.items('shared', {}, null)).map(({ title }) => title).sort(), ['Soup', 'X'])
  assert.equal(((await owner.sql('shared', 'select a, b from link', '')) as any).length, 1)
  assert.match(said, /Anna/)
})
