/**
 * `home-base shared`: the family's database as a Postgres apart, on a main server with containers. It
 * runs as an account that has nothing else, and keeps its data in FOLDER. Its programs are in the home folder,
 * which is read-only while it runs: for newer ones the container manager prepares a new one and changes them. For the container manager, not for a person: that one
 * decides who gets in, after the owner's passkey. The socket comes in FOLDER/s:
 * a folder or a link that is there already and stays as it is, because it is mounted in the containers.
 * What let-in prints goes into the file `login` that a home base sees: see knowledge-room.ts.
 */
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Keeper, OWNER } from './keeper.ts'
import { backupsOf, KeptPostgres } from './kept-postgres.ts'
import { askedToStop } from './stop.ts'
import { Postgres } from './postgres.ts'
import { Problem } from './problems.ts'
import { takeLock } from './running.ts'

const HELP = `Usage, as the account that keeps what is shared:
  shared prepare FOLDER                 gets the newest programs, in ~/postgres-programs; fails if it could not look
  shared run FOLDER                     until it is stopped; needs no internet, and writes only in FOLDER. The socket comes in FOLDER/s
  shared let-in FOLDER ID NAME          prints the login, without the socket. ID: such as of their container; owner: may also
                                        add kinds. In already: a new password. NAME is only to show; the owner needs none
  shared shut-out FOLDER LOGIN          for good: the same ID gets another login later
  shared take FOLDER FILE               in the place of what is there, what the owner kept as shared until now.
                                        Only before anybody is let in
  shared backup FOLDER                  now, besides the one of each day; prints its folder in FOLDER/knowledge-backups
  shared restore FOLDER BACKUP          one of those folders
As the owner, in their own home base:
  shared dump                           what it kept as shared until now, to the output; ends with 3 if it never did`
const TAKES: Record<string, number> = { prepare: 0, run: 0, 'let-in': 2, 'shut-out': 1, take: 1, backup: 0, restore: 1 }
const NEVER = 3

export async function shared(dataFolder: string, args: string[]): Promise<number> {
  if (args.length === 1 && args[0] === 'dump') return await dump(dataFolder)
  const [what, folder, ...given] = args
  if (!what || !folder?.startsWith('/') || !Object.hasOwn(TAKES, what) || given.length !== TAKES[what]) throw new Problem(HELP)
  const postgres = new Postgres(folder, join(homedir(), 'postgres-programs'), join(folder, 's'))
  const keeper = new Keeper(postgres)
  const [first = '', second = ''] = given
  const does: Record<string, () => Promise<unknown>> = {
    prepare: () => postgres.fetch(),
    run: () => alone(folder, () => keep(folder, postgres)),
    async 'let-in'() {
      if (!/^[a-z0-9-]{1,40}$/.test(first)) throw new Problem('An ID has small letters, digits and -.')
      const name = second || (first === OWNER ? 'the owner' : '')
      if (!/^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,39}$/u.test(name)) throw new Problem('A name begins with a letter or digit and has 40 letters at most.')
      const { socket: _, ...login } = await keeper.letIn(first, name)
      console.log(JSON.stringify(login))
    },
    'shut-out': () => keeper.shutOut(first),
    take: () => keeper.take(first),
    backup: async () => console.log(await keeper.backUp(backupsOf(folder))),
    restore: () => keeper.restore(first, 'shared'),
  }
  if (what !== 'prepare' && what !== 'run') await ready(keeper)
  await inWords(does[what]!)
  return 0
}

const OFF = /^(ENOENT|ECONNREFUSED|57P03)$/
/** It can have been started a moment ago. Then the tables come last. */
async function ready(keeper: Keeper): Promise<void> {
  const until = Date.now() + 30_000
  for (;;) {
    try { await keeper.members(); return } catch (error) {
      if (Date.now() > until) return
      const { code } = error as NodeJS.ErrnoException
      if (!(error instanceof Problem) && !OFF.test(code ?? '') && !/^(42P01|28P01|28000|42501|55000)$/.test(code ?? '')) throw error
    }
    await new Promise((then) => setTimeout(then, 300))
  }
}

async function inWords<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (OFF.test((error as NodeJS.ErrnoException).code ?? '')) throw new Problem('The database does not run now.')
    throw error
  }
}
async function alone(folder: string, work: () => Promise<void>): Promise<void> {
  const lock = takeLock(folder)
  if (!lock) throw new Problem('It runs already.')
  try { await work() } finally { lock.release() }
}

async function keep(folder: string, postgres: Postgres): Promise<void> {
  // Before anything else, so that a stop in the first moment is a neat one too.
  const stop = askedToStop()
  const stay = setInterval(() => {}, 60_000)
  const kept = new KeptPostgres(folder, postgres, (keeper) => keeper.prepareShared(), (line) => console.log(line), { updates: false })
  kept.start().then(() => console.log('What is shared is ready.'), (error) => console.log(`What is shared does not run yet. ${(error as Error).message}`))
  await stop
  clearInterval(stay)
  await kept.close()
}

/** To a file first, so that what comes out is whole or nothing. */
async function dump(dataFolder: string): Promise<number> {
  if (!existsSync(join(dataFolder, 'postgres', 'superuser'))) return NEVER
  const keeper = new Keeper(new Postgres(dataFolder))
  const folder = mkdtempSync(join(tmpdir(), 'home-base-shared-'))
  try {
    return await inWords(async () => {
      if (!await keeper.has('shared')) return NEVER
      const file = join(folder, 'shared.dump')
      await keeper.dump('shared', file)
      await pipeline(createReadStream(file), process.stdout, { end: false })
      return 0
    })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
