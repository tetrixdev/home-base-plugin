/**
 * One running home base per data folder: a second one would sign out everyone at the first,
 * and links would point to the wrong address.
 *
 * The lock is one SQLite keeps on an otherwise empty file. The system drops it when the process
 * ends, however it ends. (It also drops it when this same process opens and closes that file
 * by other means, so do not read running.lock from here, for a backup for example.)
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface Lock { release(): void }

/** Null when another process has it. */
export function takeLock(folder: string, wait = 200): Lock | null {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // The short wait is for one that is just stopping, or for isRunning() looking at the same moment.
  const db = new DatabaseSync(join(folder, 'running.lock'), { timeout: wait })
  try {
    db.exec('BEGIN EXCLUSIVE')
    return { release: () => db.close() }
  } catch (error) {
    db.close()
    if ((error as { errcode?: number }).errcode === 5) return null
    throw error
  }
}

export function isRunning(folder: string): boolean {
  const lock = takeLock(folder, 0)
  lock?.release()
  return lock === null
}
