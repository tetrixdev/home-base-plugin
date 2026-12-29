/** Troubles with the computer rather than with our code, said in words a person can act on. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** A trouble we noticed ourselves. The message is shown to the person. */
export class Problem extends Error {}

export const damaged = (file: string) => new Problem(
  `The data file is damaged, or it is not from this version of home base: ${file}\n` +
  'Put a copy of it back. Or, to begin with an empty home base, move that whole folder away.')
export const emptied = (file: string) => new Problem(
  `The data file is empty or gone, but this was a home base before: ${file}\n` +
  'Put a copy of it back. Or, to begin with an empty home base, move that whole folder away.')

/** Null when we do not know the error: then it is probably our mistake, and the details are needed. */
export function explain(error: unknown, folder: string): string | null {
  if (error instanceof Problem) return error.message
  const { code, errcode, path } = error as { code?: string; errcode?: number; path?: string }
  if (code !== 'ERR_SQLITE_ERROR') {
    const [here, there] = [resolve(folder), resolve(path ?? '/')]
    return path && (there.startsWith(here) || here.startsWith(there)) ? forFile(code, folder) : null
  }
  // https://sqlite.org/rescode.html; the higher bits only add detail.
  switch ((errcode ?? 0) & 0xff) {
    case 5: return `Another program keeps the data file busy, in ${folder}. Try again in a moment.`
    case 11: case 26: return damaged(join(folder, 'home-base.sqlite')).message
    case 13: return forFile('ENOSPC', folder)
    // Read-only, reading or writing failed, cannot open: SQLite does not say why, so find out.
    case 8: case 10: case 14: return forFile(tryWriting(folder), folder)
      ?? `Reading or writing the data failed, in ${folder}. The disk may have a problem.`
    default: return null
  }
}

function forFile(code: string | undefined, folder: string): string | null {
  switch (code) {
    case 'ENOSPC': case 'EDQUOT': return `The disk is full, so home base cannot save anything in ${folder}. Make some room and try again.`
    case 'EACCES': case 'EPERM': case 'EROFS': case 'ENOTDIR': case 'EEXIST':
      return `Home base cannot write in ${folder}. Make it a folder your account may write in, or choose another with HOME_BASE_DATA.`
    default: return null
  }
}

function tryWriting(folder: string): string | undefined {
  let probe
  try {
    probe = mkdtempSync(join(folder, 'try-'))
    writeFileSync(join(probe, 'x'), Buffer.alloc(64 * 1024))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code
  } finally {
    if (probe) rmSync(probe, { recursive: true, force: true })
  }
}
