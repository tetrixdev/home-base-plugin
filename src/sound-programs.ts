/**
 * The programs that give Claude Code a microphone on a machine without one: PulseAudio, and arecord,
 * which Claude records with. Those of the system are used when they are there. What is missing comes
 * from the distribution itself, into a folder of our own, so nobody needs to be an administrator.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, relative } from 'node:path'
import { KEEP_FREE } from './chat-files.ts'
import type { Env } from './claude.ts'
import { takeLock, type Lock } from './running.ts'
import { records } from './sound-room.ts'

const PACKAGES = ['pulseaudio', 'alsa-utils', 'libasound2-plugins']
/** The parts of PulseAudio that sound-room.ts uses. */
const PARTS = ['module-null-sink.so', 'module-pipe-source.so', 'module-native-protocol-unix.so']
/** Which packages, in which version, what we got came from. */
const FROM = 'packages.txt'
const PATIENCE = 5 * 60_000

export interface Found {
  pulseaudio: string
  pactl: string
  /** Where PulseAudio's own parts are, if not in their usual place. */
  modules: string | null
  /** The general settings of ALSA, the way in which arecord finds a microphone. */
  alsa: string | null
  /** What a program needs around it to find all this. */
  env: Record<string, string>
}
/** In words for the person. */
export class CannotFetch extends Error {}

const list = (folder: string) => { try { return readdirSync(folder) } catch { return [] } }
/** A folder of libraries can lie one deeper, under the name of the kind of processor. */
const libraries = (root: string) => ['lib', 'lib64'].map((name) => join(root, 'usr', name))
  .flatMap((lib) => [...list(lib).filter((name) => name.includes('-linux-')).map((name) => join(lib, name)), lib]).filter((folder) => existsSync(folder))

export class SoundPrograms {
  #folder: string
  #env: Env
  #fetching: Promise<void> | null = null
  #running: ChildProcess | null = null
  #closed = false
  #works: (programs: Found) => Promise<boolean>

  /** `works` tries them out for real. */
  constructor(dataFolder: string, env: Env, works = records) {
    this.#works = works
    this.#folder = join(dataFolder, 'sound-programs')
    this.#env = env
  }

  /** Null when something is missing. */
  find = (): Found | null => this.#findWith(this.#folder)
  /** `ours`: the folder with what we got ourselves. */
  #findWith(ours: string): Found | null {
    const own = libraries(ours)
    const path = [...(this.#env.PATH ?? '').split(delimiter), join(ours, 'usr/bin')]
    const program = (name: string) => path.map((folder) => join(folder, name)).find((file) => {
      try { accessSync(file, constants.X_OK); return true } catch { return false }
    })
    const plugins = [...libraries('/'), ...own].map((lib) => join(lib, 'alsa-lib')).find((folder) => existsSync(join(folder, 'libasound_module_pcm_pulse.so')))
    const [pulseaudio, pactl] = [program('pulseaudio'), program('pactl')]
    if (!pulseaudio || !pactl || !program('arecord') || !plugins) return null
    const modules = pulseaudio.startsWith(ours)
      ? own.flatMap((lib) => list(lib).filter((name) => name.startsWith('pulse-')).map((name) => join(lib, name, 'modules'))).find((folder) => existsSync(folder)) ?? null : null
    const loads = [...own.flatMap((lib) => [lib, join(lib, 'pulseaudio')]).filter((folder) => existsSync(folder)), ...(modules ? [modules] : []), ...(this.#env.LD_LIBRARY_PATH ? [this.#env.LD_LIBRARY_PATH] : [])]
    return {
      pulseaudio, pactl, modules,
      alsa: ['/', ours].map((root) => join(root, 'usr/share/alsa/alsa.conf')).find((file) => existsSync(file)) ?? null,
      env: { PATH: path.join(delimiter), ...(loads.length && { LD_LIBRARY_PATH: loads.join(':') }), ...(plugins.startsWith(ours) && { ALSA_PLUGIN_DIR: plugins }) },
    }
  }

  /** Gets them, also when they seem to be there. Asked twice, it is still done once. */
  fetch(): Promise<void> {
    return this.#fetching ??= this.#fetch(false).finally(() => { this.#fetching = null })
  }
  /** For installing and updating: gets them if they are missing, and again when the distribution has newer ones. The system's own are the system's to update. */
  refresh(): Promise<void> {
    if (this.find() && !existsSync(this.#folder)) return Promise.resolve()
    return this.#fetching ??= this.#fetch(true).finally(() => { this.#fetching = null })
  }
  async #fetch(onlyNewer: boolean): Promise<void> {
    const { bavail, bsize } = statfsSync(join(this.#folder, '..'))
    if (bavail * bsize < KEEP_FREE) throw new CannotFetch('The disk of the machine that runs home base is nearly full. Make some room there first.')
    // `install` and the page can want the same at the same moment, from two processes.
    const lock = await this.#turn()
    const fresh = `${this.#folder}.new`
    rmSync(fresh, { recursive: true, force: true })
    try {
      for (const folder of ['packages', 'lists/partial', 'cache/archives/partial', 'root']) mkdirSync(join(fresh, folder), { recursive: true })
      // The lists the system has can be missing or old. Then newer ones, for us alone. Either way apt checks
      // them against the keys of the distribution, and each package against its list.
      const ownLists = ['-o', `Dir::State::Lists=${join(fresh, 'lists')}`, '-o', `Dir::Cache=${join(fresh, 'cache')}`]
      const has = onlyNewer && this.find() ? this.#from() : ''
      let from = await this.#download(fresh, [], has)
      if (from === null) {
        await this.#run(fresh, 'apt-get', [...ownLists, 'update'])
        from = await this.#download(fresh, ownLists, has)
        if (from === null) throw new CannotFetch('The sound programs could not be downloaded. Is there internet on the machine that runs home base? Then try again.')
      }
      if (from === has) return
      for (const name of list(join(fresh, 'packages')).filter((name) => name.endsWith('.deb')))
        if (await this.#run(fresh, 'dpkg-deb', ['-x', join(fresh, 'packages', name), join(fresh, 'root')]) === null) throw new CannotFetch('The sound programs could not be unpacked. Is there room on the disk?')
      const whole = join(fresh, 'root')
      const needed = join(fresh, 'needed')
      // A later version can need something in a way that we do not see. Then all of it stays.
      const good = await this.#keepNeeded(whole, needed) && await this.#tried(needed) ? needed : await this.#tried(whole) ? whole : null
      if (this.#closed) return
      if (!good) throw new CannotFetch('The sound programs were downloaded, but do not work on this system.')
      writeFileSync(join(good, FROM), from)
      rmSync(this.#folder, { recursive: true, force: true })
      renameSync(good, this.#folder)
    } finally {
      rmSync(fresh, { recursive: true, force: true })
      lock.release()
    }
  }
  async #turn(): Promise<Lock> {
    for (const end = Date.now() + PATIENCE; !this.#closed && Date.now() < end;) {
      const lock = takeLock(`${this.#folder}.lock`, 0)
      if (lock) return lock
      await new Promise((next) => setTimeout(next, 200))
    }
    throw new CannotFetch('The sound programs are being fetched already. Try again in a few minutes.')
  }
  async #tried(folder: string): Promise<boolean> {
    const found = this.#findWith(folder)
    return found !== null && await this.#works(found)
  }
  #from(): string {
    try { return readFileSync(join(this.#folder, FROM), 'utf8') } catch { return '' }
  }
  /** Most of what the packages ask for is for parts we do not use, such as video. False when it is not complete. */
  async #keepNeeded(root: string, to: string): Promise<boolean> {
    const found = this.#findWith(root)
    if (!found) return false
    const bin = join(root, 'usr/bin')
    const start = [...['pulseaudio', 'pactl', 'arecord', 'pacat', 'aplay'].map((name) => join(bin, name)), ...PARTS.map((name) => join(found.modules ?? '', name)),
      ...libraries(root).flatMap((lib) => list(join(lib, 'alsa-lib')).filter((name) => name.endsWith('_pulse.so')).map((name) => join(lib, 'alsa-lib', name)))].filter((file) => file.startsWith(root) && existsSync(file))
    // The system's own loader says which libraries each of them takes, and from where.
    const said = await this.#run(root, 'ldd', start, found.env)
    if (said === null || said.includes('not found')) return false
    const taken = [...said.matchAll(/ => (\/.+) \(0x/g)].map(([, file]) => file!).filter((file) => file.startsWith(root))
    for (const file of new Set([...start, ...taken])) {
      const place = join(to, relative(root, file))
      mkdirSync(dirname(place), { recursive: true })
      copyFileSync(file, place)
    }
    const settings = join(root, 'usr/share/alsa')
    if (existsSync(settings)) cpSync(settings, join(to, 'usr/share/alsa'), { recursive: true })
    return true
  }
  /** What the system does not have yet, by its own account. Gives which that are, without getting them if we have the same; null when it cannot. */
  async #download(fresh: string, options: string[], has: string): Promise<string | null> {
    const plan = await this.#run(fresh, 'apt-get', [...options, 'install', '--simulate', '--no-install-recommends', ...PACKAGES])
    const wanted = [...plan?.matchAll(/^Inst (\S+) (?:\[[^\]]*\] )?\((\S+)/gm) ?? []].map(([, name, version]) => `${name}=${version}`)
    // Nothing to do, and still something is missing: that is not for this to solve.
    if (!wanted.length) return null
    const from = `${wanted.sort().join('\n')}\n`
    return from === has || await this.#run(join(fresh, 'packages'), 'apt-get', [...options, 'download', ...wanted]) !== null ? from : null
  }
  /** What it said, or null when it failed. */
  #run(folder: string, file: string, args: string[], env: Record<string, string> = {}): Promise<string | null> {
    if (this.#closed) return Promise.resolve(null)
    return new Promise((done, fail) => {
      const child = this.#running = spawn(file, args, { cwd: folder, env: { PATH: this.#env.PATH, ...env, HOME: folder, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: PATIENCE })
      let said = ''
      child.stdout!.on('data', (data) => { said += data })
      child.on('error', () => fail(new CannotFetch('Home base can only get the sound programs by itself on Debian and Ubuntu. Install PulseAudio, alsa-utils and the PulseAudio plugin for ALSA on that machine, and press again.')))
      child.on('close', (code) => done(code === 0 ? said : null))
    })
  }
  async close(): Promise<void> {
    this.#closed = true
    this.#running?.kill()
    await this.#fetching?.catch(() => { /* nobody waits for it now */ })
  }
}
