/**
 * A copy of the data from right before an update, to go back to. One at a time, in the data folder
 * itself: what the chat keeps of files is never changed afterwards, so there both have the same bytes
 * on the disk and it takes no room. Only while home base does not run. Putting it back: way-back.ts.
 */
import { chmodSync, copyFileSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SECRET } from './sealed.ts'
import { COPY } from './way-back.ts'

/**
 * Only of use while it runs, got again by itself, or left by a write that was cut off. The live files of Postgres are no copy to go back
 * to: its backups are, which come along. A newer structure only adds, so the program from before works with it.
 */
const NOT = /^(before-update.*|running\.lock|handed\.key\.new|proxy|dictation|sound-programs.*|postgres|postgres-programs.*|.*-(wal|shm|journal))$/
const FILES = new Set(['files', 'handed', 'knowledge-backups'])

function linkAll(from: string, to: string): void {
  mkdirSync(to, { mode: 0o700 })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [here, there] = [join(from, entry.name), join(to, entry.name)]
    if (entry.isDirectory()) linkAll(here, there)
    else if (entry.isFile()) linkSync(here, there)
  }
}

export function copyData(folder: string): void {
  const fresh = join(folder, `${COPY}.new`)
  rmSync(fresh, { recursive: true, force: true })
  mkdirSync(fresh, { mode: 0o700 })
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const { name } = entry
    const [here, there] = [join(folder, name), join(fresh, name)]
    if (NOT.test(name)) continue
    if (FILES.has(name)) linkAll(here, there)
    else if (name === SECRET) {
      // Nobody may read this one, so a plain copy by the same account leaves it out.
      chmodSync(here, 0o600)
      try { writeFileSync(there, readFileSync(here), { mode: 0 }) } finally { chmodSync(here, 0) }
    } else if (name.endsWith('.sqlite')) {
      // By SQLite itself, so that what is not in the file yet comes along.
      const db = new DatabaseSync(here, { timeout: 5000 })
      try { db.prepare('VACUUM INTO ?').run(there) } finally { db.close() }
      chmodSync(there, 0o600)
    } else if (entry.isFile()) copyFileSync(here, there)
  }
  const copy = join(folder, COPY)
  rmSync(copy, { recursive: true, force: true })
  renameSync(fresh, copy)
}

/** What the person deletes should not stay in it for long. */
export function dropOldCopy(folder: string, now = Date.now()): void {
  // One that failed or was cut off while it was made.
  rmSync(join(folder, `${COPY}.new`), { recursive: true, force: true })
  const copy = join(folder, COPY)
  const made = statSync(copy, { throwIfNoEntry: false })?.ctimeMs
  if (made !== undefined && now - made > 7 * 24 * 60 * 60_000) rmSync(copy, { recursive: true, force: true })
}
