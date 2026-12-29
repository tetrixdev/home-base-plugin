/**
 * Files in the chat: those a person gives along, and copies of those Claude hands over. These two
 * are kept apart, because Claude may read the first without asking: a copy among them would let it
 * read anything. Each file has a folder of its own in the data folder, under a name we made; the name the person sees is only the last part of it, for Claude. They arrive in
 * pieces, because many web servers let no more than 1 MB through at once. A picture comes with a
 * smaller copy (its view), made by the browser: that is what Claude looks at and what pages show.
 */
import { appendFileSync, closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { type Cipheriv, createCipheriv, randomBytes, randomUUID } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import { Lexer } from 'marked'
import { FileAnswer, type Route } from './app.ts'
import type { ChatRecord } from './chat-record.ts'
import { Refusal } from './refusal.ts'
import { sealed, secretOf, unsealed } from './sealed.ts'

/** `picture`: there is a view of it. */
export interface ChatFile { id: string; name: string; type: string; size: number; picture?: true }
/** key: it is kept scrambled, and this turns it back once it is unsealed. */
interface About extends ChatFile { viewSize: number; key?: string }
export type Part = 'file' | 'view'
/** Given by the person, or handed over by Claude. */
const FROM = ['files', 'handed'] as const

const MB = 1024 * 1024
export const MAX_FILE = 100 * MB
/** Claude takes 32 MB per message, and pictures grow by a third on the way. */
export const MAX_VIEW = MB
export const MAX_FILES = 20
/** What stays free on the disk, for everything else on this machine. */
export const KEEP_FREE = 1024 * MB
const DAY = 24 * 60 * 60_000
/** One that is in no conversation is forgotten after this long. A message that was never sent may still hold it. */
const UNSENT = 7 * DAY
/** The most of a file that is given for a preview. */
const START = MB
const ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/
const GONE = 'This file is not there any more. Attach it again.'

/** Fits on any disk, and has nothing in it that is not a name. */
export function safeName(given: string): string {
  let letters = [...given.normalize('NFC').slice(0, 1000).replace(/[\p{C}\p{Zl}\p{Zp}/\\]/gu, '_').trim().replace(/^\.+/, '')]
  // Too long: something in the middle goes, because the end says what kind of file it is.
  while (Buffer.byteLength(letters.join('')) > 200) letters = letters.toSpliced(letters.length >> 1, 1)
  return letters.join('') || 'file'
}
export const inWords = (size: number) => size < 1000 ? `${size} bytes` : size < 1e6 ? `${Math.ceil(size / 1000)} KB` : size < 1e9 ? `${(size / 1e6).toFixed(1)} MB` : `${(size / 1e9).toFixed(1)} GB`

// --- what Claude hands over ---

/** Added to what Claude is told, after everything else. */
export const HOW_TO_HAND_OVER = 'The person reads this conversation on a web page, often on another device than this machine. ' +
  'To give them a file, write [[file: /full/path/of/the/file]] on a line of its own, with an empty line before and after it. They get it there as a download. ' +
  'Do this only for files they asked for or will want to have.'
/** The most in one answer. */
export const MAX_HANDED = 10
/** As much as a page reads as Markdown. */
const MAX_ANSWER = 200_000
/** The lines in an answer that hand over a file, and the answer without them. Only in a plain paragraph: not in code, a quote, a list or HTML. */
export function handedOver(text: string, most: number): { text: string; paths: string[] } {
  const paths: string[] = []
  if (!text.includes('[[file:') || text.length > MAX_ANSWER) return { text, paths }
  try {
    const rest = new Lexer().blockTokens(text, []).map(({ type, raw }) => type !== 'paragraph' ? raw : raw.split('\n').filter((line) => {
      const [, path] = paths.length < most && /^\[\[file:\s*(\S.*?)\s*\]\]\s*$/.exec(line) || []
      if (path) paths.push(path)
      return !path
    }).join('\n'))
    return { text: paths.length ? rest.join('').trim() : text, paths }
  } catch {
    // Nested so deep that it cannot be read.
    return { text, paths: [] }
  }
}
/**
 * A copy is not kept as it is. Reading is what Claude often does without asking, and no rule about
 * its commands stops `cat` with a star in the path. To turn this back, it has to run a program,
 * which it asks for, and a key.
 */
const scrambled = (key: Buffer) => createCipheriv('aes-256-ctr', key, Buffer.alloc(16))
/** The key to a copy. */
function keyOf(given: string, secret: Buffer): Buffer {
  // Until December 2026 it was not sealed.
  if (given.length === 64) return Buffer.from(given, 'hex')
  try { return unsealed(given, secret) } catch { throw new Refusal(410, 'The key to this copy is gone. Ask Claude for the file again.') }
}
const WHY: Record<string, string> = { ENOENT: 'It is not there.', ENOTDIR: 'It is not there.', EACCES: 'Home base may not read it.', EPERM: 'Home base may not read it.' }
const NO_FILE = 'It is not a normal file.'

export class ChatFiles {
  #folder: string
  #record: ChatRecord
  #secret: Buffer
  #now: () => number
  #free: () => number
  /** Per person, when. */
  #tidied = new Map<string, number>()

  constructor(folder: string, record: ChatRecord, now: () => number, free = () => { const { bavail, bsize } = statfsSync(folder); return bavail * bsize }) {
    this.#folder = folder
    this.#secret = secretOf(folder)
    this.#record = record
    this.#now = now
    this.#free = free
  }

  // --- where they are ---

  /** Of one person. Right in it are only folders with names of ours, so nothing a program could take for settings. */
  folderOf(personId: string, from: typeof FROM[number] = 'files'): string {
    const folder = join(this.#folder, from, personId)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    return folder
  }
  #place(personId: string, id: unknown): string {
    if (typeof id !== 'string' || !ID.test(id)) throw new Refusal(404, GONE)
    const handed = join(this.folderOf(personId, 'handed'), id)
    return existsSync(handed) ? handed : join(this.folderOf(personId), id)
  }
  #about(personId: string, id: unknown): About {
    const place = this.#place(personId, id)
    try {
      return JSON.parse(readFileSync(join(place, 'about.json'), 'utf8'))
    } catch {
      throw new Refusal(404, GONE)
    }
  }
  #path(personId: string, { id, name }: ChatFile, part: Part): string {
    return part === 'view' ? join(this.#place(personId, id), 'view.jpg') : join(this.#place(personId, id), 'file', name)
  }
  /** One that has arrived as a whole, or null. */
  #whole(personId: string, id: unknown): ChatFile | null {
    try {
      const { viewSize, key, ...file } = this.#about(personId, id)
      const has = (part: Part) => statSync(this.#path(personId, file, part)).size
      return has('file') === file.size && (!viewSize || has('view') === viewSize) ? file : null
    } catch {
      return null
    }
  }

  // --- arriving ---

  begin(personId: string, { name, type, size, viewSize = 0 }: Record<string, unknown>): ChatFile {
    const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
    if (typeof name !== 'string' || typeof type !== 'string' || !count(size) || !count(viewSize)) throw new Refusal(400, 'Not possible.')
    if (size > MAX_FILE) throw new Refusal(413, `This file is ${inWords(size)}. The most is ${inWords(MAX_FILE)}.`)
    if (viewSize > MAX_VIEW) throw new Refusal(413, 'Too much data.')
    this.#tidy(personId)
    this.#mustFit(size + viewSize)
    const file: ChatFile = { id: randomUUID(), name: safeName(name), type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type.slice(0, 100) : '', size, ...(viewSize && { picture: true as const }) }
    mkdirSync(join(this.#place(personId, file.id), 'file'), { recursive: true, mode: 0o700 })
    for (const part of ['file', 'view'] as const)
      if (part === 'file' || viewSize) writeFileSync(this.#path(personId, file, part), '', { mode: 0o600 })
    writeFileSync(join(this.#place(personId, file.id), 'about.json'), JSON.stringify({ ...file, viewSize } satisfies About), { mode: 0o600 })
    return file
  }
  /** Adds a piece, and says how much is there now. One that came before changes nothing, so it can be sent again. */
  piece(personId: string, id: unknown, part: Part, at: number, bytes: Buffer): { at: number } {
    const about = this.#about(personId, id)
    if (part === 'view' && !about.viewSize) throw new Refusal(400, 'Not possible.')
    const path = this.#path(personId, about, part)
    const there = statSync(path).size
    if (at !== there) return { at: there }
    if (there + bytes.length > (part === 'view' ? about.viewSize : about.size)) throw new Refusal(413, 'This file changed while it was sent. Attach it again.')
    // One that is no picture would stop Claude, now and at each later message of the conversation.
    if (part === 'view' && !there && bytes.subarray(0, 3).toString('hex') !== 'ffd8ff') throw new Refusal(400, 'Not possible.')
    this.#mustFit(bytes.length)
    appendFileSync(path, bytes)
    return { at: there + bytes.length }
  }
  #mustFit(more: number): void {
    if (this.#free() - more < KEEP_FREE) throw new Refusal(507, `The disk of this machine is too full for this. Home base leaves ${inWords(KEEP_FREE)} free.`)
  }

  /**
   * A copy of a file Claude names, and where it really is. Checked and copied from the same opened
   * file, so nothing can be put in its place in between. change: what to keep instead, for a small file.
   */
  async take(personId: string, given: string, wanted: () => boolean, most = MAX_FILE, change?: (whole: Buffer) => Buffer): Promise<{ file: ChatFile; path: string }> {
    const id = randomUUID()
    const place = join(this.folderOf(personId, 'handed'), id)
    this.#tidy(personId)
    try {
      if (!isAbsolute(given)) throw new Refusal(400, 'Claude did not give its full path.')
      const path = await realpath(given)
      // Looked at first, because only opening a device can already do something.
      if (!(await stat(path)).isFile()) throw new Refusal(400, NO_FILE)
      await using from = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const { size, ino, dev } = await from.stat()
      const now = await stat(path)
      if (!(await from.stat()).isFile() || now.ino !== ino || now.dev !== dev || await realpath(path) !== path) throw new Refusal(400, NO_FILE)
      const tooLarge = (size: number) => { if (size > most) throw new Refusal(413, `It is too large: ${inWords(size)}. The most is ${inWords(most)}.`) }
      tooLarge(size)
      this.#mustFit(size)
      const file: ChatFile = { id, name: safeName(basename(path)), type: '', size: 0 }
      mkdirSync(join(place, 'file'), { recursive: true, mode: 0o700 })
      await using to = await open(this.#path(personId, file, 'file'), 'wx', 0o600)
      const key = randomBytes(32)
      const cipher = scrambled(key)
      const piece = Buffer.alloc(MB)
      const pieces: Buffer[] = []
      for (;;) {
        const { bytesRead } = await from.read(piece, 0, piece.length, file.size)
        if (!bytesRead) break
        if (!wanted()) throw new Refusal(409, 'Home base stopped before it was copied.')
        file.size += bytesRead
        tooLarge(file.size)
        this.#mustFit(bytesRead)
        if (change) pieces.push(Buffer.from(piece.subarray(0, bytesRead)))
        else await to.appendFile(cipher.update(piece.subarray(0, bytesRead)))
      }
      if (change) {
        const whole = change(Buffer.concat(pieces))
        file.size = whole.length
        await to.appendFile(cipher.update(whole))
      }
      writeFileSync(join(place, 'about.json'), JSON.stringify({ ...file, viewSize: 0, key: sealed(key, this.#secret) } satisfies About), { mode: 0o600 })
      return { file, path }
    } catch (error) {
      rmSync(place, { recursive: true, force: true })
      throw error instanceof Refusal ? error : new Refusal(400, WHY[(error as NodeJS.ErrnoException).code ?? ''] ?? 'It could not be read.')
    }
  }

  // --- in a message ---

  /** What a page says it sends along, as files that are really there for this person. Null: not all of them are. */
  given(personId: string, ids: unknown): ChatFile[] | null {
    if (ids === undefined) return []
    if (!Array.isArray(ids) || ids.length > MAX_FILES) return null
    // Not one that Claude handed over: what goes to Claude is only what the person gave.
    const files = [...new Set(ids)].map((id) => existsSync(join(this.folderOf(personId, 'handed'), String(id))) ? null : this.#whole(personId, id))
    return files.includes(null) ? null : files as ChatFile[]
  }
  /** A message as Claude gets it: words, or parts as in the Messages API. */
  forClaude(personId: string, text: string, files: ChatFile[]): string | object[] {
    if (!files.length) return text
    const there = files.map(({ id }) => this.#whole(personId, id))
    const lines = files.map((file, i) => !there[i] ? `${JSON.stringify(file.name)}: not there any more`
      // Quoted, so that a name cannot go on as if it were our words.
      : `${JSON.stringify(this.#path(personId, file, 'file'))} (${inWords(file.size)}${file.picture ? ', a picture, shown here at most 2000 pixels wide or high' : ''})`)
    return [
      ...there.filter((file) => file?.picture).map((file) => ({
        type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(this.#path(personId, file!, 'view')).toString('base64') },
      })),
      { type: 'text', text: `[Attached by the person:\n${lines.join('\n')}]` },
      ...(text.trim() ? [{ type: 'text', text }] : []),
    ]
  }

  // --- to pages ---

  read(personId: string, id: unknown, part: Part): FileAnswer {
    const file = this.#whole(personId, id)
    if (!file || (part === 'view' && !file.picture)) throw new Refusal(404, GONE)
    const path = this.#path(personId, file, part)
    const { key } = this.#about(personId, id)
    return new FileAnswer(path, statSync(path).size, ...(key ? [scrambled(keyOf(key, this.#secret))] : []))
  }
  /** Enough of it for a preview. */
  start(personId: string, id: unknown): Buffer {
    const { path, size, through: [cipher] } = this.read(personId, id, 'file')
    const bytes = Buffer.alloc(Math.min(size, START))
    const file = openSync(path, 'r')
    try {
      const got = bytes.subarray(0, readSync(file, bytes, 0, bytes.length, 0))
      return cipher ? (cipher as Cipheriv).update(got) : got
    } finally {
      closeSync(file)
    }
  }

  // --- going ---

  /** Except those that are in a message. */
  drop(personId: string, ids: Iterable<unknown>): void {
    const held = this.#record.files()
    for (const id of ids) if (!held.has(id as string)) rmSync(this.#place(personId, id), { recursive: true, force: true })
  }
  /** Attached once and never sent. What never arrived as a whole goes sooner: no page knows of it any more. */
  #tidy(personId: string): void {
    if (this.#now() - (this.#tidied.get(personId) ?? 0) < DAY) return
    this.#tidied.set(personId, this.#now())
    for (const folder of FROM.map((from) => this.folderOf(personId, from))) this.drop(personId, readdirSync(folder).filter((id) => ID.test(id) && this.#now() - statSync(join(folder, id)).mtimeMs > (this.#whole(personId, id) ? UNSENT : DAY)))
  }
}

/** What the page around the chat calls. Each is only about files of who is signed in. */
export function fileRoutes(files: ChatFiles): Record<string, Route> {
  const part = (query: URLSearchParams): Part => query.get('part') === 'view' ? 'view' : 'file'
  return {
    'POST /api/files/begin': { run: ({ session, body }) => files.begin(session.personId, body) },
    'POST /api/files/piece': { bytes: true, run: ({ session, query, bytes }) => files.piece(session.personId, query.get('id'), part(query), Number(query.get('at') ?? NaN), bytes) },
    'POST /api/files/drop': { run: ({ session, body }) => files.drop(session.personId, [body.id]) },
    'GET /api/files/start': { run: ({ session, query }) => files.start(session.personId, query.get('id')) },
    'GET /api/files/read': { byItself: true, run: ({ session, query }) => files.read(session.personId, query.get('id'), part(query)) },
  }
}
