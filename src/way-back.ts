/**
 * The way back from an update that does not work: files, packages, Node.js and data as they were.
 * A note stands from before the first change until the new version runs, or all is back. So when the
 * computer goes off halfway, the next start finishes it. That is why this needs nothing but Node.js
 * itself, may be cut off at any point, and can always be done again.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { nodeBack, root, suffix } from './packages.ts'
import { Problem } from './problems.ts'
import { takeLock, type Lock } from './running.ts'
import { forceAll, writeWhole } from './whole-file.ts'

/** The copy of the data from right before an update, in the data folder. */
export const COPY = 'before-update'
/** From which commit to which, and where the data is. `back`: it is on the way back already. */
export interface Note { from: string; to: string; data: string; back?: true }
const NOTE = join(root, '.lock/update.json')

/** One update at a time; the system lets go of it when the update ends in any way. */
export const takeUpdate = (wait: number): Lock | null => takeLock(join(root, '.lock/update'), wait)
export const noted = (): Note | null => existsSync(NOTE) ? JSON.parse(readFileSync(NOTE, 'utf8')) as Note : null
/** From here on the way back can be found, also after a power cut: what it needs is on the disk first. */
export function setNote(note: Note): void {
  forceAll(note.data)
  mkdirSync(dirname(NOTE), { recursive: true, mode: 0o700 })
  forceAll(root)
  writeWhole(NOTE, JSON.stringify(note), 0o600)
}
export const dropNote = (): void => rmSync(NOTE, { force: true })

const git = (...args: string[]): string => {
  const { status, stdout, stderr, error } = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 60_000 })
  if (status !== 0) throw new Problem(`The files of the version from before could not be put back. git says: ${(stderr || error?.message || 'nothing').trim()}`)
  return stdout
}
/** Only what the update brought, so what the person changed in other files stays. */
function filesBack({ from, to }: Note): void {
  // What a git that was cut off leaves: its locks, and an index that can be damaged, because git does not flush that one.
  // The reset makes it anew. No other git works here: we have the lock of the update.
  const branch = git('rev-parse', '--symbolic-full-name', 'HEAD').trim()
  for (const name of ['index', 'index.lock', 'HEAD.lock', `${branch}.lock`]) rmSync(resolve(root, git('rev-parse', '--git-path', name).trim()), { force: true })
  git('reset', '--quiet', from)
  const changed = git('diff', '--name-status', '--no-renames', '-z', from, to).split('\0')
  const old: string[] = []
  for (let i = 0; i + 1 < changed.length; i += 2) {
    if (changed[i] === 'A') rmSync(join(root, changed[i + 1]!), { force: true })
    else old.push(changed[i + 1]!)
  }
  if (old.length) git('checkout', '--quiet', '--', ...old)
}
/** Nothing may have a data file open. The copy is never touched before what it replaces is out of the way. */
export function putBack(folder: string): void {
  const [copy, aside] = [join(folder, COPY), join(folder, `${COPY}.aside`)]
  for (const name of existsSync(copy) ? readdirSync(copy) : []) {
    rmSync(aside, { recursive: true, force: true })
    // First, or a file from before would get the changes of the new one.
    for (const more of ['-wal', '-shm']) rmSync(join(folder, `${name}${more}`), { force: true })
    if (existsSync(join(folder, name))) renameSync(join(folder, name), aside)
    renameSync(join(copy, name), join(folder, name))
  }
  for (const done of [aside, copy]) rmSync(done, { recursive: true, force: true })
}

/** Only for who has the lock of the update, and with home base stopped. */
export function wayBack(note: Note): void {
  // With a full disk that can fail, and going back matters more.
  try { setNote({ ...note, back: true }) } catch { /* the note without it is there, or nothing was changed */ }
  filesBack(note)
  nodeBack()
  const lock = takeLock(note.data, 5000)
  if (!lock) throw new Problem(`Something still uses the data, in ${note.data}.`)
  try { putBack(note.data) } finally { lock.release() }
  forceAll(note.data)
  forceAll(root)
  dropNote()
}

/**
 * Before anything else of this version is used: an update that was cut off is undone, and then the
 * same command begins again, with the files from before. True when there is nothing to do.
 */
export function finished(args: string[]): boolean {
  const note = noted()
  if (!note) return true
  // What does not start anything keeps off the lock: held for a moment, it would look like an update that goes on.
  if (!['here', 'start', 'install', 'update'].includes(args[0] ?? 'here')) {
    console.error('An update is going on, or the last one was cut off. Still so in a minute? Then this puts the version from before back, with its data, and starts it:  ./home-base install')
    return false
  }
  const lock = takeUpdate(note.back ? 60_000 : 1000)
  // Its update still goes on, and this is part of it.
  if (!lock && !note.back) return true
  if (!lock) {
    console.error('An update did not work, and the version from before is being put back. Try again in a minute.')
    return false
  }
  try {
    if (noted()) {
      // It can be trying again and again to start the new version. Not when we are that service.
      if (args[0] !== 'start') spawnSync('systemctl', ['--user', 'stop', `home-base${suffix}.service`], { timeout: 30_000 })
      wayBack(noted()!)
      console.error('The last update was cut off. The version from before is back, with its data.')
    }
  } catch (error) {
    console.error(`The last update was cut off, and the version from before is not back yet. ${(error as Error).message}\nThe data from before it is safe, in ${join(note.data, COPY)}. Run this again:  ./home-base install`)
    return false
  } finally {
    lock.release()
  }
  // Node.js forgot what nohup said, so it is said again. See the file home-base.
  const again = process.env.HOME_BASE_NOHUP ? `trap '' HUP; exec "$0" "$@"` : 'exec "$0" "$@"'
  process.execve!('/bin/sh', ['sh', '-c', again, join(root, 'home-base'), ...args], process.env)
  return false
}
