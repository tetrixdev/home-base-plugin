/** The backups that home base makes by itself. On a set clock, so an hour takes no time. */
import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as soon } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import pg from 'pg'
import { backupsOf, KeptPostgres } from '../src/kept-postgres.ts'
import { Knowledge, type Connection } from '../src/knowledge.ts'
import { Postgres } from '../src/postgres.ts'
import { askedToStop, hurried } from '../src/stop.ts'
import { database, PROGRAMS } from './databases.ts'
import { tempFolder } from './helpers.ts'

const HOUR = 60 * 60_000
/** Kept up as home base does it. */
async function kept(t: TestContext) {
  const folder = tempFolder(t)
  const postgres = new Postgres(folder, PROGRAMS)
  t.after(() => postgres.stop())
  const said: string[] = []
  let mine: Knowledge | undefined
  let login!: Connection
  const one = new KeptPostgres(folder, postgres, async (keeper) => { const given = await keeper.prepare('Owner'); login = given.own; mine ??= new Knowledge(given) }, (line) => said.push(line), { updates: false })
  // The clock below goes an hour at once, and this one looks three times a minute. And tidying is not what this is about.
  one.keeper.endTooLong = async () => []
  one.keeper.tidy = async () => {}
  let closed = false
  const close = async () => { if (!closed) { closed = true; await mine?.close() } }
  t.after(close)
  const all = () => readdirSync(backupsOf(folder)).sort()
  /** What one holds, the newest or one before, seen by putting it back. */
  const inOne = async (at = -1) => { await one.keeper.restore(join(backupsOf(folder), all().at(at)!), 'own'); return (await mine!.items('own', {}, null)).map(({ title }) => title) }
  return { postgres, one, said, all, inOne, close, get mine() { return mine! }, get login() { return login } }
}
const until = async (is: () => boolean, what: string) => {
  const end = performance.now() + 10_000
  while (!is()) { assert.ok(performance.now() < end, `waited for ${what}`); await soon() }
}

test('backups: what changed is in one within the hour, without changes there is one a day, and a stop makes the last', { timeout: 30_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.UTC(2030, 0, 1, 20, 30) })
  const home = await kept(t)
  let asked = 0
  // Counted as they are made: of a day that is over only the newest is kept.
  let made = 0
  let busy = 0
  /** Holds up one that is made, so that it is still at work. */
  let waits: Promise<void> | null = null
  const { backUp, changes } = home.one.keeper
  home.one.keeper.changes = async () => { asked++; busy++; try { return await changes() } finally { busy-- } }
  home.one.keeper.backUp = async (...given) => { busy++; try { const to = await backUp.apply(home.one.keeper, given); made++; await waits; return to } finally { busy-- } }
  await home.one.start()
  await until(() => home.all().some((name) => !name.endsWith('.new')) && !busy, 'the first one')
  /** An hour on, until it has looked and is done. */
  const hour = async () => {
    const before = asked
    t.mock.timers.tick(HOUR)
    await until(() => asked > before, 'the look of this hour')
    for (let still = 0; still < 50; still++) { await soon(); if (busy) still = 0 }
    return made
  }
  assert.equal(await hour(), 1, 'nothing changed')
  await home.mine.save('own', [{ kind: 'note', title: 'after the first one of the day' }], '')
  assert.equal(await hour(), 2)
  assert.equal(await hour(), 2, 'nothing changed since')
  assert.equal(await hour(), 3, 'a new day')
  await home.mine.sql('own', 'delete from item', '')
  assert.equal(await hour(), 4)
  assert.deepEqual(await home.inOne(-2), ['after the first one of the day'])
  // The first change after an older one was put back is new too, whatever number the changes before had.
  await home.mine.save('own', [{ kind: 'note', title: 'after putting back' }], '')
  assert.equal(await hour(), 5)
  // A stop while one is being made: what came in after that one began is in another.
  await home.mine.save('own', [{ kind: 'note', title: 'goes into the one of this hour' }], '')
  let goOn = () => {}
  waits = new Promise<void>((done) => { goOn = done })
  t.mock.timers.tick(HOUR)
  await until(() => made === 6, 'the one of this hour')
  await home.mine.save('own', [{ kind: 'note', title: 'just before the stop' }], '')
  t.mock.timers.tick(1000)
  const closed = home.one.close()
  goOn()
  await closed
  assert.equal(home.postgres.runs, false)
  assert.equal(made, 7)
  await home.postgres.start()
  assert.deepEqual((await home.inOne()).sort(), ['after putting back', 'after the first one of the day', 'goes into the one of this hour', 'just before the stop'])
})

test('after a power cut Postgres starts again with all that was in it, whatever the cut left of the files that say it runs', { timeout: 40_000 }, async (t) => {
  const home = await database(t, 'Owner', false)
  await home.open(home.login).save('own', [{ kind: 'note', title: 'from before' }], '')
  const locks = [join(home.folder, 'postgres/data/postmaster.pid'), join(home.postgres.socket, '.s.PGSQL.5432.lock')]
  // Empty, zeros, and the number that another program has now.
  for (const [at, left] of ['', '\0'.repeat(80), `${process.pid}\n${home.folder}/postgres/data\n`].entries()) {
    await home.postgres.stop()
    for (const lock of locks) writeFileSync(lock, left)
    await home.postgres.start()
    const one = home.open(await home.keeper.prepare('Owner'))
    assert.deepEqual((await one.items('own', {}, null)).map(({ title }) => title), ['from before'], `${at}`)
  }
})

/** The last backup waits for ever, because somebody holds what it has to read. */
async function stuck(t: TestContext) {
  const home = await kept(t)
  await home.one.start()
  await until(() => home.all().length > 0 && !home.all().some((name) => name.endsWith('.new')), 'the first one')
  await home.mine.save('own', [{ kind: 'note', title: 'late' }], '')
  await home.close()
  // Not through home base, which would keep a timer of its own from before the clock is set.
  const other = new pg.Client({ host: home.login.socket, ...home.login })
  other.on('error', () => {})
  await other.connect()
  await other.query('begin; lock table item in access exclusive mode')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let closed = false
  const closing = home.one.close().then(() => { closed = true })
  await until(() => home.all().some((name) => name.endsWith('.new')), 'the last one')
  assert.equal(closed, false)
  /** Postgres is gone and nothing that is not whole looks like a backup. */
  const ended = async () => {
    await closing
    assert.equal(home.postgres.runs, false)
    assert.equal(home.all().filter((name) => !name.endsWith('.new')).length, 1)
  }
  return { ended }
}
test('backups: one at a stop that takes too long is cut off, and Postgres still stops', { timeout: 20_000 }, async (t) => {
  const { ended } = await stuck(t)
  t.mock.timers.tick(5000)
  await ended()
})
// Last in this file: it can be asked to hurry only once.
test('backups: asked to stop a second time, it does not wait for the last one', { timeout: 20_000 }, async (t) => {
  delete process.env.HOME_BASE_NOHUP
  const stop = askedToStop()
  // A terminal that closes says so twice. That stops home base, and never cuts off the backup.
  process.emit('SIGHUP')
  await stop
  const { ended } = await stuck(t)
  process.emit('SIGHUP')
  process.emit('SIGINT')
  // Seen at once here. That home base is still at work would say nothing: ending Postgres takes a while anyway.
  assert.equal(await Promise.race([hurried.then(() => 'cut off'), soon('goes on')]), 'goes on')
  process.emit('SIGINT')
  await ended()
})
