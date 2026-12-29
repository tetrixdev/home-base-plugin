/**
 * The folders that home base makes itself: the one Claude works in unless a person chooses
 * another, and the empty one for dictation. Claude Code asks once whether it may trust the folder
 * it starts in. For these two home base says yes; for every other folder a person does.
 */
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { homeOf, type Env } from './claude.ts'
import { suffix } from './packages.ts'
import type { Store } from './store.ts'

const NOTE = 'workspace-made'

export class OwnFolders {
  readonly workspace: string
  readonly dictation: string
  #store: Store
  constructor(store: Store, env: Env) {
    this.#store = store
    this.workspace = join(homeOf(env), `claude-workspace${suffix}`)
    this.dictation = join(store.folder, 'dictation')
  }

  /** Private, like a home folder. An existing folder stays as it is, and does not become ours. */
  make(folder: string): void {
    const made = mkdirSync(folder, { recursive: true, mode: 0o700 })
    if (made && folder === this.workspace) this.#store.setNote(NOTE, which(folder))
  }
  /** Whether this is really one of the two, and still the one that was made. */
  is(folder: string): boolean {
    try {
      const { uid, mode } = lstatSync(folder)
      if (realpathSync(folder) !== folder || uid !== process.getuid?.() || mode & 0o022) return false
      if (folder === this.dictation) return readdirSync(folder).length === 0
      return folder === this.workspace && this.#store.note(NOTE) === which(folder)
    } catch {
      return false
    }
  }
}
/** One that a person typed: where it really is. `make`: it may be one that is not there yet. Fails with words for the person. */
export function typedFolder(typed: string, env: Env, make: (folder: string) => void): string {
  const path = typed.trim().replace(/^~(?=\/|$)/, homeOf(env))
  if (!isAbsolute(path) || /[\0-\x1f]/.test(path)) throw new Error('Type the whole path, starting with / or ~/.')
  try {
    const folder = normalize(path).replace(/(.)\/+$/, '$1')
    make(folder)
    const real = realpathSync(folder)
    if (statSync(real).isDirectory()) return real
  } catch { /* said below */ }
  throw new Error('This folder cannot be used or made.')
}
/** As a person writes it. */
export function inShort(folder: string, env: Env): string {
  const home = homeOf(env)
  return folder === home || folder.startsWith(`${home}/`) ? `~${folder.slice(home.length)}` : folder
}
/** Another folder that is later put in its place has another number or time. */
function which(folder: string): string {
  const { dev, ino, birthtimeNs } = lstatSync(folder, { bigint: true })
  return `${dev}:${ino}:${birthtimeNs}`
}

/** Without spaces, line ends and the bar beside a long path: how it is laid out depends on the width. */
const bare = (text: string) => text.replace(/[\s│]/g, '')
const QUESTION = /^─*Trustthisfolder\?(.*?)Filesherecanruncodewithoutasking\.Learnmore(?::https:\/\/code\.claude\.com\/docs\/[a-z/-]+)?(❯?)No,exit(❯?)Yes,Itrustthisfolderentertoconfirm·esctocancel$/

/**
 * Which answer is chosen, if the screen shows nothing but Claude Code's question about exactly this
 * folder. In a repository it asks about all of that, with other words: null, as for anything else.
 */
export function chosen(shown: string, folder: string): 'yes' | 'no' | null {
  const [, named, no, yes] = QUESTION.exec(bare(shown)) ?? []
  if (named !== bare(folder) || !no === !yes) return null
  return yes ? 'yes' : 'no'
}

const [DOWN, ENTER] = ['\x1b[B', '\r']
const pause = (ms: number) => new Promise((next) => setTimeout(next, ms))
interface Terminal { shown(): Promise<string>; write(keys: string): void; goesOn(): boolean }
/**
 * Says yes to that question. "elsewhere": it is not that question. "over": keys went in, whatever came
 * of it, so this must not be tried again. After each key nothing more is typed until the screen shows
 * what that key did, however long that takes, or a key could answer the question that comes next.
 * Claude Code ignores an Enter that comes too soon after the question and goes back to "No": then again.
 */
export async function trustOwn(own: OwnFolders, folder: string, { shown, write, goesOn }: Terminal, patience = 30_000): Promise<'yes' | 'elsewhere' | 'over'> {
  const now = async () => goesOn() && own.is(folder) ? chosen(await shown(), folder) : null
  const end = performance.now() + patience
  /** What it shows once it is no longer this. */
  const after = async (before: 'yes' | 'no') => {
    let answer: 'yes' | 'no' | null = before
    while (answer === before && performance.now() < end) { await pause(20); answer = await now() }
    // What it draws can be seen half done.
    if (answer === null) { await pause(150); answer = await now() }
    return answer
  }
  let answer = await now()
  if (!answer) return 'elsewhere'
  for (let i = 0; i < 6; i++) {
    if (answer === 'no') {
      write(DOWN)
      answer = await after('no')
    }
    if (answer !== 'yes' || !goesOn()) return 'over'
    write(ENTER)
    answer = await after('yes')
    if (answer !== 'no') return answer === null && goesOn() ? 'yes' : 'over'
    await pause(600)
    answer = await now()
  }
  return 'over'
}
