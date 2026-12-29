/**
 * Small files that home base cannot start without. A write that the computer only keeps in its memory
 * can be gone after a power cut, or leave an empty file. So these are forced to the disk, and a file is
 * the one from before or the new one, never half. What is in SQLite and Postgres is safe by itself.
 */
import { spawnSync } from 'node:child_process'
import { closeSync, fchmodSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** @param mode Who may read it, whatever the surroundings say. */
export function writeWhole(path: string, content: string | Buffer, mode: number): void {
  const fresh = `${path}.new`
  // Of one that was cut off.
  rmSync(fresh, { force: true })
  const file = openSync(fresh, 'wx', mode)
  try {
    fchmodSync(file, mode)
    writeFileSync(file, content)
    fsyncSync(file)
  } finally { closeSync(file) }
  renameSync(fresh, path)
  forceNames(dirname(path))
}
/** Which names are in this folder, such as after a change of name. */
export function forceNames(folder: string): void {
  const names = openSync(folder, 'r')
  try { fsyncSync(names) } finally { closeSync(names) }
}
/** All that was written on the disk of this folder: for many files at once. */
export const forceAll = (folder: string): void => { spawnSync('sync', ['-f', folder], { timeout: 60_000 }) }
