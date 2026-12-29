/**
 * Postgres for home base alone: its programs from the distribution, unpacked in a folder of our own
 * so nobody needs to be an administrator, and the one server that runs from it. It listens on a
 * socket file and never on a port. A Postgres that the system has already is not touched.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Problem } from './problems.ts'
import { takeLock } from './running.ts'
import { forceNames, writeWhole } from './whole-file.ts'

/** The login that may do everything. See keeper.ts for how little it does. */
export const SUPERUSER = 'home_base'
/** What one connection may take, in kB. A person can raise the limits of Postgres itself for their own login. */
const MEMORY = 512 * 1024
const PATIENCE = 20 * 60_000
/** These belong to the system's own loader, and newer ones run older programs. All others come along, so an upgrade of the system does not break ours. */
const OF_THE_SYSTEM = /^(ld-linux.*|lib(c|m|dl|rt|pthread|resolv|util|nss_.*))\.so/
const FROM = 'packages.txt'
const COPIED = 'copied.json'
const LOOKED = 'looked'
const stamp = (file: string) => { const { size, mtimeMs } = statSync(file); return `${size} ${mtimeMs}` }
/** Whether the system has got its lists of packages in the last three days. */
function listsAreFresh(): boolean {
  try { return Date.now() - statSync('/var/lib/apt/lists').mtimeMs < 3 * 24 * 60 * 60_000 } catch { return false }
}
/** The folder in which a program of this account works, or null: it does not run. */
function worksIn(pid: string): string | null {
  try { return readlinkSync(`/proc/${pid}/cwd`) } catch { return null }
}
const someoneWorksIn = (folder: string) => readdirSync('/proc').some((pid) => /^\d+$/.test(pid) && worksIn(pid) === realpathSync(folder))
export class NoPostgres extends Problem {}

/** What a program said, or null when it failed. */
function run(file: string, args: string[], { cwd = '/', env = {} }: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn(file, args, { cwd, env: { PATH: process.env.PATH, LC_ALL: 'C', ...env }, stdio: ['ignore', 'pipe', process.env.HOME_BASE_DEBUG ? 'inherit' : 'ignore'], timeout: PATIENCE })
    let said = ''
    child.stdout.on('data', (data) => { said += data })
    child.on('error', () => done(null))
    child.on('close', (code) => done(code === 0 ? said : null))
  })
}

export class Postgres {
  /** The data, the socket and the password of the superuser. */
  readonly folder: string
  readonly socket: string
  #programs: string
  #data: string
  #child: ChildProcess | null = null

  /** @param socket A folder for it; its path cannot be longer than about 90 letters. */
  constructor(dataFolder: string, programs = join(dataFolder, 'postgres-programs'), socket = join(dataFolder, 'postgres', 's')) {
    this.folder = join(dataFolder, 'postgres')
    this.#programs = programs
    this.#data = join(this.folder, 'data')
    this.socket = socket
  }
  get #next() { return `${this.#programs}.next` }
  get #before() { return `${this.#programs}.before` }
  get #refused() { return `${this.#programs}.refused` }
  get runs(): boolean { return this.#child !== null }
  has = (): boolean => existsSync(join(this.#programs, FROM))
  get password(): string { return readFileSync(join(this.folder, 'superuser'), 'utf8') }
  get #env() { return { LD_LIBRARY_PATH: join(this.#programs, 'lib'), LC_ALL: 'C', TZ: 'UTC' } }
  /** Runs one of its own programs with a login. */
  program = (name: string, args: string[], user: string, password: string) => run(join(this.#programs, 'bin', name), ['-h', this.socket, '-U', user, ...args], { env: { ...this.#env, PGPASSWORD: password } })

  /** When it last knew that these are the newest, or null. */
  looked(): Date | null {
    try { return new Date(readFileSync(join(this.folder, LOOKED), 'utf8')) } catch { return null }
  }
  /** "18.7", as the distribution calls it. */
  version = (): string => /postgresql-\d+=([\d.]+)/.exec(this.#from())?.[1] ?? 'unknown'
  #from(folder = this.#programs): string {
    try { return readFileSync(join(folder, FROM), 'utf8') } catch { return '' }
  }
  /**
   * Gets the programs. Newer ones, such as with a repaired leak, are only laid ready: the next `start`
   * takes them. True when there are some to take.
   */
  async fetch(): Promise<boolean> {
    const lock = takeLock(`${this.#programs}.lock`, 0)
    if (!lock) throw new NoPostgres('Postgres is being fetched already. Try again in a minute.')
    const fresh = `${this.#programs}.new`
    rmSync(fresh, { recursive: true, force: true })
    try {
      for (const name of ['packages', 'root', 'lists/partial', 'cache/archives/partial']) mkdirSync(join(fresh, name), { recursive: true })
      const own = ['-o', `Dir::State::Lists=${join(fresh, 'lists')}`, '-o', `Dir::Cache=${join(fresh, 'cache')}`]
      const ready = existsSync(this.#next)
      const has = this.#systemChanged() ? '' : this.#from(ready ? this.#next : this.#programs)
      // The lists of the system can be old, and then they know of nothing newer. Else our own, for this one time.
      let got = listsAreFresh() ? await this.#download(fresh, [], has) : null
      if (!got) {
        await run('apt-get', [...own, 'update'])
        got = await this.#download(fresh, own, has)
      }
      if (!got) throw new NoPostgres('Postgres could not be fetched. Home base does that by itself on Debian and Ubuntu, with internet.')
      const looked = () => { mkdirSync(this.folder, { recursive: true, mode: 0o700 }); writeWhole(join(this.folder, LOOKED), new Date().toISOString(), 0o600) }
      if (got === has) { looked(); return ready }
      // These were tried, and did not run here. After a week once more: perhaps it was the disk that was full.
      if (this.has() && existsSync(this.#refused) && Date.now() - statSync(this.#refused).mtimeMs < 7 * 24 * 60 * 60_000 && readFileSync(this.#refused, 'utf8') === got) return false
      for (const name of readdirSync(join(fresh, 'packages'))) await run('dpkg-deb', ['-x', join(fresh, 'packages', name), join(fresh, 'root')])
      const made = join(fresh, 'made')
      if (!await this.#layOut(join(fresh, 'root'), made)) throw new NoPostgres('Postgres was fetched, but does not work on this system.')
      writeFileSync(join(made, FROM), got)
      const to = this.has() ? this.#next : this.#programs
      rmSync(to, { recursive: true, force: true })
      // Its programs too: once they have their name, they count as whole.
      await run('sync', ['-f', made])
      renameSync(made, to)
      forceNames(dirname(to))
      looked()
      return to === this.#next
    } finally {
      rmSync(fresh, { recursive: true, force: true })
      lock.release()
    }
  }
  /** apt checks each package against the keys of the distribution. Gives which it got, without getting them if we have the same. */
  async #download(fresh: string, options: string[], has: string): Promise<string | null> {
    // The data belongs to one main version. Another one cannot read it, so that is never taken by itself.
    const version = this.#dataVersion() ?? /Depends: postgresql-(\d+)/.exec(await run('apt-cache', [...options, 'depends', 'postgresql']) ?? '')?.[1]
    if (!version) return null
    const main = [`postgresql-${version}`, `postgresql-client-${version}`]
    // Of what it needs only the libraries: the rest makes a server of the system out of it.
    const plan = await run('apt-get', [...options, 'install', '--simulate', '--no-install-recommends', ...main])
    const libraries = [...plan?.matchAll(/^Inst (lib\S+)/gm) ?? []].map(([, name]) => name!).filter((name) => !name.endsWith('-perl'))
    const newest = await run('apt-cache', [...options, 'policy', ...main, ...libraries])
    const wanted = [...newest?.matchAll(/^(\S+):\n.*\n\s+Candidate: (\d\S*)/gm) ?? []].map(([, name, at]) => `${name}=${at}`).sort()
    if (wanted.length !== main.length + libraries.length) return null
    const from = `${wanted.join('\n')}\n`
    return from === has || await run('apt-get', [...options, 'download', ...wanted], { cwd: join(fresh, 'packages') }) !== null ? from : null
  }
  #dataVersion(): string | null {
    try { return readFileSync(join(this.#data, 'PG_VERSION'), 'utf8').trim() } catch { return null }
  }
  /** Some libraries are a copy of the system's own. When the system repairs one, ours is old. One that is gone is no reason: ours still works. */
  #systemChanged(): boolean {
    try {
      const copied = JSON.parse(readFileSync(join(existsSync(this.#next) ? this.#next : this.#programs, COPIED), 'utf8')) as Record<string, string>
      return Object.entries(copied).some(([file, was]) => existsSync(file) && stamp(file) !== was)
    } catch {
      return true
    }
  }
  /** Laid out as the distribution does, because Postgres looks for its parts from where its program is. */
  async #layOut(root: string, to: string): Promise<boolean> {
    const at = 'usr/lib/postgresql'
    const share = 'usr/share/postgresql'
    const version = readdirSync(join(root, at))[0]!
    for (const folder of [at, share, 'lib']) mkdirSync(join(to, folder), { recursive: true })
    for (const folder of [at, share]) renameSync(join(root, folder, version), join(to, folder, version))
    symlinkSync(join(at, version, 'bin'), join(to, 'bin'))
    const folders = ['usr/lib', 'lib'].map((name) => join(root, name)).filter((lib) => existsSync(lib))
      .flatMap((lib) => readdirSync(lib).filter((name) => name.includes('-linux-')).map((name) => join(lib, name)))
    const needs = await run('ldd', ['postgres', 'initdb', 'pg_ctl', 'pg_dump', 'pg_restore', 'psql'].map((name) => join(to, 'bin', name)), { env: { LD_LIBRARY_PATH: folders.join(':') } })
    if (needs === null || needs.includes('not found')) return false
    const copied: Record<string, string> = {}
    for (const file of new Set([...needs.matchAll(/ => (\/.+) \(0x/g)].map(([, path]) => path!))) {
      if (OF_THE_SYSTEM.test(basename(file))) continue
      copyFileSync(file, join(to, 'lib', basename(file)))
      if (!file.startsWith(root)) copied[file] = stamp(file)
    }
    writeFileSync(join(to, COPIED), JSON.stringify(copied))
    return await run(join(to, 'bin/postgres'), ['--version'], { env: { LD_LIBRARY_PATH: join(to, 'lib') } }) !== null
  }

  /** Runs until `stop`. Takes newer programs if they are ready, and the ones from before again if those do not run: then it says so. */
  async start(): Promise<string | null> {
    // Cut off while they changed places.
    if (!this.has() && existsSync(this.#before)) renameSync(this.#before, this.#programs)
    if (!this.has()) await this.fetch()
    if (existsSync(this.#next)) {
      rmSync(this.#before, { recursive: true, force: true })
      renameSync(this.#programs, this.#before)
      renameSync(this.#next, this.#programs)
    }
    let said: string | null = null
    try {
      await this.#run()
    } catch (error) {
      if (!existsSync(this.#before)) throw error
      said = `Postgres ${this.version()} does not run here, so the one from before goes on. ${(error as Error).message}`
      await this.stop()
      writeFileSync(this.#refused, this.#from())
      rmSync(this.#programs, { recursive: true, force: true })
      renameSync(this.#before, this.#programs)
      await this.#run()
    }
    rmSync(this.#before, { recursive: true, force: true })
    return said
  }
  async #run(): Promise<void> {
    for (const folder of [this.folder, this.socket]) mkdirSync(folder, { recursive: true, mode: 0o700 })
    if (!existsSync(join(this.#data, 'PG_VERSION'))) {
      const secret = join(this.folder, 'superuser')
      writeWhole(secret, randomBytes(24).toString('base64url'), 0o600)
      // Beside it first: cut off halfway, it would look as if it were there.
      const fresh = `${this.#data}.new`
      rmSync(fresh, { recursive: true, force: true })
      // By password for everyone: over a socket file in a container, the same user number would otherwise be the owner.
      if (await run(join(this.#programs, 'bin/initdb'), ['-D', fresh, '-U', SUPERUSER, `--pwfile=${secret}`, '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C'], { env: this.#env }) === null)
        throw new NoPostgres('Postgres could not make its folder. Is there room on the disk?')
      rmSync(this.#data, { recursive: true, force: true })
      renameSync(fresh, this.#data)
      forceNames(this.folder)
    }
    // One that was left when home base was ended the hard way.
    // It says so in both files, by its number. After a power cut that number can be of any other program, and Postgres would wait for that.
    for (const left of [join(this.#data, 'postmaster.pid'), join(this.socket, '.s.PGSQL.5432.lock')]) {
      if (!existsSync(left)) continue
      const pid = parseInt(readFileSync(left, 'utf8'))
      if (!(pid > 0)) {
        // Empty or zeros, also after a power cut, and then Postgres never starts. One that is only just writing it works in its data already.
        if (!someoneWorksIn(this.#data)) rmSync(left, { force: true })
        continue
      }
      const works = worksIn(String(pid))
      if (works === realpathSync(this.#data)) await run(join(this.#programs, 'bin/pg_ctl'), ['stop', '-D', this.#data, '-m', 'fast', '-w', '-t', '30'], { env: this.#env })
      else if (works) rmSync(left)
    }
    const child = this.#child = spawn('sh', ['-c', `ulimit -v ${MEMORY} && exec "$0" "$@"`, join(this.#programs, 'bin/postgres'), '-D', this.#data, '-k', this.socket,
      ...['listen_addresses=', 'max_connections=100', 'shared_buffers=32MB', 'max_wal_size=128MB', 'temp_file_limit=1GB', 'lock_timeout=3s', 'statement_timeout=30s', 'idle_in_transaction_session_timeout=30s'].flatMap((set) => ['-c', set])],
      { env: { ...this.#env, PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'pipe'],
        // Not in our group: Ctrl+C in a terminal goes to all of that, and we still make a backup before it stops.
        detached: true })
    await new Promise<void>((done, fail) => {
      let said = ''
      const timer = setTimeout(() => fail(new NoPostgres('Postgres does not start.')), 60_000)
      child.on('error', () => fail(new NoPostgres('Postgres does not start.')))
      child.on('close', () => {
        clearTimeout(timer)
        if (this.#child === child) this.#child = null
        fail(new NoPostgres(`Postgres does not start: ${said.trim().split('\n').at(-1)}`))
      })
      child.stderr!.on('data', (data) => {
        if (said.length < 20_000) said += data
        if (said.includes('ready to accept connections')) { clearTimeout(timer); done() }
      })
    })
  }
  async stop(): Promise<void> {
    const child = this.#child
    if (!child) return
    const gone = new Promise((done) => child.once('close', done))
    // Ends connections and closes the data in order.
    child.kill('SIGINT')
    await gone
  }
}
