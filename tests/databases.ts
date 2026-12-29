/** Two home bases, each with a Postgres of its own; the first is the main server and keeps what is shared. */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import pg from 'pg'
import { Keeper } from '../src/keeper.ts'
import { Knowledge, type Connection, type Login } from '../src/knowledge.ts'
import { Postgres } from '../src/postgres.ts'
import { tempFolder } from './helpers.ts'

/** Its programs are fetched once and kept, also for the next time. */
export const PROGRAMS = process.env.HOME_BASE_TEST_POSTGRES ?? join(homedir(), '.cache/home-base-test-postgres/programs')

export async function database(t: TestContext, name: string, shared: boolean) {
  const folder = tempFolder(t)
  const postgres = new Postgres(folder, PROGRAMS)
  await postgres.start()
  t.after(() => postgres.stop())
  const keeper = new Keeper(postgres)
  const login = await keeper.prepare(name, { shared })
  const open = (given: Login) => {
    const one = new Knowledge(given)
    t.after(() => one.close())
    return one
  }
  return { folder, postgres, keeper, login, open }
}
/** All of it as one action, without home base in between: the login that Claude has can do that too. */
export async function straight({ socket, ...login }: Connection, text: string): Promise<void> {
  const client = new pg.Client({ host: socket, ...login })
  await client.connect()
  try { await client.query(text) } finally { await client.end() }
}
export async function family(t: TestContext) {
  const [main, annas] = await Promise.all([database(t, 'Owner', true), database(t, 'Anna', false)])
  const shared = await main.keeper.letIn('anna', 'Anna')
  return { ...main, owner: main.open(main.login), annas, shared, anna: annas.open({ own: annas.login.own, shared }) }
}
