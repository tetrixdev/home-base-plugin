/**
 * Finds keys in what a program says, and puts their names there instead. Every piece of twelve or
 * more signs of a key counts, also when colours, line ends, spaces or backslashes stand in between,
 * and also as it is written in base64, in hex, in a web address, in JSON or in HTML. In a web address,
 * in JSON and in HTML each program writes other signs as a code, so there the codes are read back.
 */

export interface Key { name: string; value: string }
/** Where a key stands in a value: the names of the fields and the places in lists on the way to it. `null` at the end: in the name of a field itself. */
export interface Found { key: string; path: (string | number | null)[] }
/** Hiding something shorter would hide ordinary words too. */
export const SHORTEST = 8
/** So many signs in a row are no accident. */
const PIECE = 12
const GRAM = 4
/** How a key begins at some makers. The same for everybody, so no secret, and it may stand in a manual. */
export const BEGINS = /^(sk-ant-[a-z]+\d+-|sk-proj-|sk-|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA|hf_|hcloud_)/

/** What looks like a key of a known maker, stored or not. */
const LOOKS = /(?<![\w-])(sk-(ant|proj|live|test)?[\w-]{24,}|gh[pousr]_\w{30,}|github_pat_\w{40,}|glpat-[\w-]{20,}|xox[abprs]-[\w-]{20,}|AKIA[A-Z0-9]{16}(?!\w)|hf_\w{30,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/
/** A long word with only letters and dashes is no key. */
export const looksLikeKey = (text: string) => /\d/.test(LOOKS.exec(text)?.[0] ?? '') || /PRIVATE KEY-----/.test(LOOKS.exec(text)?.[0] ?? '')

const small = (text: string) => text.replace(/%[\dA-F]{2}/g, (code) => code.toLowerCase())
const inWeb = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)
const inCodes = (text: string) => text.replace(/[&<>'"]/g, (sign) => `u00${sign.charCodeAt(0).toString(16)}`)
const inHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** The first and last line of a key in a file are the same for everybody. */
const ownPart = (value: string) => value.replace(/-----(BEGIN|END) [A-Z0-9 ]+-----/g, '\n').trim() || value
const countOf = (text: string) => bared(Buffer.from(text)).length
/** Counted the way it is looked for, so without spaces and backslashes. */
export const longEnough = (value: string) => countOf(ownPart(value)) >= SHORTEST

/** How a key can be written. */
function formsOf(value: string): Buffer[] {
  const plain = ownPart(value)
  const own = plain.replace(BEGINS, '')
  const bare = countOf(own) < PIECE ? plain : own
  const bytes = Buffer.from(value)
  // Without the +, because the second way to read a text leaves those out.
  const forms = [bare, bare.replaceAll('+', ''), encodeURIComponent(bare), inWeb(bare), small(inWeb(bare)), inCodes(bare), inHtml(bare), bytes.toString('hex'), bytes.toString('hex').toUpperCase()]
  // Inside something longer, such as "user:key", the signs at its edges depend on what is beside it.
  for (const before of [0, 1, 2]) {
    const inner = Buffer.concat([Buffer.alloc(before), bytes]).toString('base64').slice([0, 2, 3][before], Math.floor((before + bytes.length) * 8 / 6))
    forms.push(inner, inner.replaceAll('+', '-').replaceAll('/', '_'))
  }
  // The zeros of UTF-16 do not count, so what is left of a letter such as é is its byte in Latin-1.
  const wide = Buffer.from(bare, 'utf16le')
  return [...[...new Set(forms)].map((form) => Buffer.from(form)), wide, Buffer.from(wide).swap16()]
}

/** What can stand between the signs of a key without making it unreadable: line ends, spaces, backslashes, and the zeros of UTF-16. */
const ESCAPE = 0x1b
const BRACKET = 0x5b
const BACKSLASH = 0x5c
const PERCENT = 0x25
const PLUS = 0x2b
const AMPERSAND = 0x26
const [BETWEEN, SLASHED, COLOURED, IN_WEB, IN_HTML] = [1, 2, 3, 4, 5]
/** What a sign can be the beginning of. 0: it counts itself. */
const KIND = new Uint8Array(256)
for (const sign of '\n\r\t \0') KIND[sign.charCodeAt(0)] = BETWEEN
KIND[BACKSLASH] = SLASHED
KIND[ESCAPE] = COLOURED
KIND[PERCENT] = KIND[PLUS] = IN_WEB
KIND[AMPERSAND] = IN_HTML
/** A colour code is never longer. */
const MAX_COLOUR = 32

/** The end of a colour code whose [ is at `at`. -1: it is not whole yet. */
function colourEnd(text: Uint8Array, at: number): number {
  const most = at + MAX_COLOUR - 1
  let end = at + 1
  while (end < text.length && end < most && !(text[end]! >= 0x40 && text[end]! <= 0x7e)) end++
  return end === text.length && end < most ? -1 : end
}
/** What a hexadecimal digit stands for. 16: it is none. */
const digitOf = (sign: number) => sign >= 0x30 && sign <= 0x39 ? sign - 0x30 : (sign | 0x20) >= 0x61 && (sign | 0x20) <= 0x66 ? (sign | 0x20) - 0x57 : 16
const codeAt = (text: Uint8Array, at: number) => digitOf(text[at]!) * 16 + digitOf(text[at + 1]!)
/** The last place of the sign that a web address has at `at`: of %27, but also of %2527, which is written twice. `at` itself: it is only a %. Below zero (~place): there can be more of it. */
function webEnd(text: Uint8Array, at: number): number {
  for (let last = at; ; last += 2) {
    if (last > at && codeAt(text, last - 1) !== PERCENT) return last
    if (last + 1 >= text.length) return ~last
    if (digitOf(text[last + 1]!) === 16) return last
    if (last + 2 >= text.length) return ~last
    if (digitOf(text[last + 2]!) === 16) return last
  }
}
const [N, R, T, U, X] = [...'nrtux'].map((sign) => sign.charCodeAt(0)) as [number, number, number, number, number]
const HASH = 0x23
const SEMICOLON = 0x3b
const NAMED = Object.entries({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }).map(([name, sign]) => ({ name: Buffer.from(`${name};`), sign: sign.charCodeAt(0) }))
/** So many digits say every sign there is, also with a few zeros before it. */
const MOST_DIGITS = 7
/** What can follow an & in HTML: a #, or the first letter of a name. */
const AFTER_AND = new Uint8Array(256)
for (const sign of '#algq') AFTER_AND[sign.charCodeAt(0)] = 1
/** Used again each time. `cut`: there can be more of it. */
const inHtmlHere = { sign: 0, last: 0, cut: false }
/** The sign that HTML has at `at`, such as &#39; or &amp;, and its last place. Also of &amp;#39;, which is written twice. */
function readHtml(text: Uint8Array, at: number): typeof inHtmlHere {
  const here = inHtmlHere
  here.sign = AMPERSAND
  here.last = at
  here.cut = false
  while (here.sign === AMPERSAND) {
    let next = here.last + 1
    if (next >= text.length) { here.cut = true; break }
    if (!AFTER_AND[text[next]!]) break
    if (text[next] === HASH) {
      const base = text[next + 1] === X || text[next + 1] === 0x58 ? 16 : 10
      const first = next += base === 16 ? 2 : 1
      let code = 0
      for (; next < text.length && next < first + MOST_DIGITS && digitOf(text[next]!) < base; next++) code = code * base + digitOf(text[next]!)
      if (next >= text.length) { here.cut = true; break }
      if (next === first || text[next] !== SEMICOLON) break
      here.sign = code
      here.last = next
      continue
    }
    let found = false
    for (const { name, sign } of NAMED) {
      let same = 0
      while (same < name.length && text[next + same] === name[same]) same++
      if (next + same >= text.length && same < name.length) here.cut = true
      if (same < name.length) continue
      found = true
      here.sign = sign
      here.last = next + same - 1
      break
    }
    if (!found) break
    here.cut = false
  }
  return here
}
const isLetter = (sign: number | undefined) => sign === N || sign === R || sign === T || sign === U || sign === X
/** The last place of a line end, colour code or other sign that is written out, as in JSON, with its letter at `at`. 0: it is none. -1: not whole yet. */
function writtenEnd(text: Uint8Array, at: number): number {
  if (text[at] !== U && text[at] !== X) return at
  const digits = text[at] === U ? 4 : 2
  const last = at + digits
  let code = 0
  for (let i = 1; i <= digits; i++) {
    if (at + i >= text.length) return -1
    const digit = digitOf(text[at + i]!)
    code = code * 16 + digit
    if (digit === 16) return 0
  }
  if (code !== ESCAPE) return last
  return last + 1 === text.length ? -1 : text[last + 1] === BRACKET ? colourEnd(text, last + 1) : last
}

interface Bared { signs: Uint8Array; places: Uint32Array; ends: Uint32Array; length: number; open: number; written: boolean }
/** Used again for the next text, because new room for each takes longer than the reading. One for each way to read. */
const roomFor = (size: number) => ({ signs: new Uint8Array(size), places: new Uint32Array(size), ends: new Uint32Array(size) })
const rooms = [roomFor(0), roomFor(0)]
const KEPT = 1024 * 1024
function room(which: number, size: number): ReturnType<typeof roomFor> {
  if (size > KEPT) return roomFor(size)
  if (rooms[which]!.signs.length < size) rooms[which] = roomFor(Math.min(KEPT, size * 2))
  return rooms[which]!
}
/**
 * Only the signs that count, and where each of them stands: until the next text is read. `open`: where something begins that is not whole yet.
 * `written`: there are, or can be, signs that are written out, as in JSON (\n, \u0027), in HTML (&#39;) or in a web address (%27, and + for a space).
 * With `unwritten` those are read as what they stand for, whichever of them a program chose to write so, and a + is left out.
 * That is a second way to read a text and not the only one: the n after a backslash can also be of the key itself.
 * Only then there are `ends`: the last place of each sign. `more`: there can be more after this.
 */
function bared(text: Uint8Array, unwritten = false, more = false): Bared {
  const { signs, places, ends } = room(unwritten ? 1 : 0, text.length)
  let length = 0
  let written = false
  /** A sign that was written out counts like any other. */
  const put = (sign: number, first: number, last: number) => {
    if (sign <= 0x20 || sign === BACKSLASH || sign === PLUS) return
    signs[length] = sign
    places[length] = first
    ends[length++] = last
  }
  /** One that has a number in Unicode stands for the bytes it has in UTF-8. */
  const putCode = (code: number, first: number, last: number) => {
    if (code < 0x80) put(code, first, last)
    else if (code <= 0x10ffff) for (const byte of Buffer.from(String.fromCodePoint(code))) put(byte, first, last)
  }
  for (let at = 0; at < text.length; at++) {
    const sign = text[at]!
    const kind = KIND[sign]
    if (kind === 0) {
      signs[length] = sign
      if (unwritten) ends[length] = at
      places[length++] = at
      continue
    }
    if (kind === BETWEEN) continue
    if (kind === IN_WEB) {
      if (!unwritten) {
        written ||= sign === PLUS || at + 1 === text.length || digitOf(text[at + 1]!) < 16
        signs[length] = sign
        places[length++] = at
        continue
      }
      if (sign === PLUS) continue
      const end = webEnd(text, at)
      if (end < 0 && more) return { signs, places, ends, length, open: at, written }
      const last = end < 0 ? ~end : end
      put(last === at ? PERCENT : codeAt(text, last - 1), at, last)
      at = last
      continue
    }
    if (kind === IN_HTML) {
      if (!unwritten) {
        written ||= at + 1 === text.length || AFTER_AND[text[at + 1]!] === 1
        signs[length] = sign
        places[length++] = at
        continue
      }
      const found = readHtml(text, at)
      if (found.cut && more) return { signs, places, ends, length, open: at, written }
      putCode(found.sign, at, found.last)
      at = found.last
      continue
    }
    if (kind === SLASHED) {
      if (!unwritten) {
        written ||= at + 1 === text.length || isLetter(text[at + 1])
        continue
      }
      const from = at
      // In JSON within JSON there are more of them.
      while (text[at + 1] === BACKSLASH) at++
      if (at + 1 === text.length) return { signs, places, ends, length, open: from, written }
      if (!isLetter(text[at + 1])) continue
      const letter = at + 1
      const end = writtenEnd(text, letter)
      if (end < 0) return { signs, places, ends, length, open: from, written }
      if (end) at = end
      if (end === letter + 4 && text[letter] === U) putCode(codeAt(text, end - 3) * 256 + codeAt(text, end - 1), from, end)
      // This one is a byte.
      if (end === letter + 2 && text[letter] === X) put(codeAt(text, end - 1), from, end)
      continue
    }
    if (at + 1 === text.length) return { signs, places, ends, length, open: at, written }
    if (text[at + 1] === BRACKET) {
      const end = colourEnd(text, at + 1)
      if (end < 0) return { signs, places, ends, length, open: at, written }
      at = end
      continue
    }
    signs[length] = sign
    if (unwritten) ends[length] = at
    places[length++] = at
  }
  return { signs, places, ends, length, open: -1, written }
}
/** Each way to read it. */
function readings(text: Uint8Array, more = false): Bared[] {
  const plain = bared(text)
  return plain.written ? [plain, bared(text, true, more)] : [plain]
}

/** Every form, as each way to read finds it. */
function readFormsOf(value: string): Uint8Array[] {
  const read = formsOf(value).flatMap((text) => readings(text).map(({ signs, length }) => signs.slice(0, length)))
  return [...new Map(read.map((form) => [Buffer.from(form).toString('latin1'), form])).values()]
}

/** With the backslashes before it, which belong to it: left behind alone they would make JSON unreadable. */
function unescaped(text: Uint8Array, at: number): number {
  while (at > 0 && text[at - 1] === BACKSLASH) at--
  return at
}

interface Spot { form: Uint8Array; at: number; name: string }
const gramAt = (signs: Uint8Array, at: number) => (signs[at]! | signs[at + 1]! << 8 | signs[at + 2]! << 16 | signs[at + 3]! << 24) >>> 0
const slot = (gram: number) => Math.imul(gram, 0x9e3779b1) >>> 10

export class Hider {
  /** Every four signs in a row of every form, and a quick look whether there can be any. */
  readonly #spots = new Map<number, Spot[]>()
  readonly #quick = new Uint8Array(1 << 22)
  /** A piece that counts always has four signs in a row at one of the places we look, this far apart. */
  readonly #step: number
  readonly none: boolean
  /** Bytes. More is never held back: a key does not have so much in between. */
  readonly most: number

  constructor(keys: Key[]) {
    let shortest = PIECE
    let longest = 0
    for (const { name, value } of keys)
      for (const form of readFormsOf(value)) {
        const { length } = form
        if (length < SHORTEST) continue
        shortest = Math.min(shortest, length)
        longest = Math.max(longest, length)
        for (let at = 0; at + GRAM <= length; at++) {
          const gram = gramAt(form, at)
          this.#quick[slot(gram)] = 1
          const spots = this.#spots.get(gram)
          if (spots) spots.push({ form, at, name })
          else this.#spots.set(gram, [{ form, at, name }])
        }
      }
    this.#step = shortest - GRAM + 1
    this.none = this.#spots.size === 0
    this.most = 2 * longest + 4096
  }

  /** The longest piece of a form that these four signs are in. */
  #around(signs: Uint8Array, length: number, at: number): { from: number; to: number; name: string; whole: number } | null {
    const gram = gramAt(signs, at)
    if (!this.#quick[slot(gram)]) return null
    let best = null
    for (const { form, at: inForm, name } of this.#spots.get(gram) ?? []) {
      let [from, to] = [at, at + GRAM]
      while (from > 0 && inForm - (at - from) > 0 && signs[from - 1] === form[inForm - (at - from) - 1]) from--
      while (to < length && inForm + (to - at) < form.length && signs[to] === form[inForm + (to - at)]) to++
      if (!best || to - from > best.to - best.from) best = { from, to, name, whole: form.length }
    }
    return best
  }
  #pieces(signs: Uint8Array, length: number): { from: number; to: number; name: string }[] {
    const found: { from: number; to: number; name: string }[] = []
    for (let at = 0; at + GRAM <= length;) {
      const piece = this.#quick[slot(gramAt(signs, at))] ? this.#around(signs, length, at) : null
      if (piece && piece.to - piece.from >= Math.min(PIECE, piece.whole)) {
        const from = Math.max(piece.from, found.at(-1)?.to ?? 0)
        found.push({ ...piece, from })
        at = piece.to
      } else at += this.#step
    }
    return found
  }

  /** Where in the text these are, the first one first. Read in two ways they can lie over each other. */
  #stretches(text: Buffer, read: Bared[]): { first: number; last: number; name: string }[] {
    const found = read.flatMap(({ signs, places, ends, length }, way) => this.#pieces(signs, length).map(({ from, to, name }) => ({ first: unescaped(text, places[from]!), last: (way ? ends : places)[to - 1]!, name })))
    if (read.length > 1) found.sort((one, other) => one.first - other.first || other.last - one.last)
    return found
  }

  finds(text: string): boolean {
    return this.#which(text) !== null
  }
  /** The name of the first key that is in it. */
  #which(text: string): string | null {
    if (this.none) return null
    for (const { signs, length } of readings(Buffer.from(text))) {
      const [piece] = this.#pieces(signs, length)
      if (piece) return piece.name
    }
    return null
  }
  /** In any text of a value. Not in its JSON: there a line end is a backslash and an n, and that n would stand in the middle of a key. */
  findsIn(value: unknown): boolean {
    return this.where(value) !== null
  }
  /** The same, and says where. */
  where(value: unknown): Found | null {
    if (!value || typeof value !== 'object') {
      const key = this.#which(String(value ?? ''))
      return key === null ? null : { key, path: [] }
    }
    for (const [name, each] of Object.entries(value)) {
      const step = Array.isArray(value) ? Number(name) : name
      const named = typeof step === 'string' ? this.#which(step) : null
      if (named !== null) return { key: named, path: [null] }
      const found = this.where(each)
      if (found) return { key: found.key, path: [step, ...found.path] }
    }
    return null
  }
  /**
   * `more`: there can be more after this. Then `rest` is what has to be looked at again together with that, because
   * it may be the beginning of a key. `seen`: how much of the text, or of the rest, has been shown already.
   */
  clean(text: Buffer, more = false, seen = 0): { ready: Buffer; rest: Buffer; seen: number } {
    if (this.none || !text.length) return { ready: text.subarray(seen), rest: Buffer.alloc(0), seen: 0 }
    const read = readings(text, more)
    const holds = read.map((one) => more ? this.#holds(text, one) : { from: text.length, show: text.length })
    const hold = { from: Math.min(...holds.map(({ from }) => from)), show: Math.min(...holds.map(({ show }) => show)) }
    const found = this.#stretches(text, read)
    const parts: Buffer[] = []
    let at = seen
    let before = ''
    for (const { first, last, name } of found) {
      if (last < at) continue
      if (first >= hold.show) break
      // The same key, read in both ways.
      if (first >= at || name !== before) parts.push(text.subarray(at, Math.max(at, first)), Buffer.from(`[hidden: ${name}]`))
      at = last + 1
      before = name
    }
    const shown = Math.max(at, hold.show)
    const ready = !at && shown === text.length ? text : Buffer.concat([...parts, text.subarray(at, shown)])
    return { ready, rest: text.subarray(hold.from), seen: shown - hold.from }
  }
  /** `from`: what comes next has to be looked at together with this. `show`: up to here it can be shown now. */
  #holds(text: Buffer, { signs, places, length, open }: Bared): { from: number; show: number } {
    const until = open < 0 ? text.length : open
    const last = length >= GRAM ? this.#around(signs, length, length - GRAM) : null
    const from = length ? Math.min(until, unescaped(text, places[last ? last.from : Math.max(0, length - GRAM + 1)]!)) : until
    // A line that is done, such as an answer of a tool server, need not wait for so little.
    return { from, show: !last && open < 0 && text.at(-1) === 0x0a ? text.length : from }
  }
  /** Where the end of a text begins to be a key that is not there far enough to be hidden. Its length: nowhere. */
  begins(text: Buffer): number {
    const read = readings(text, true)
    let until = Math.min(text.length, ...read.map(({ signs, places, length }) => {
      let most = 0
      if (length >= GRAM) for (const { form, at } of this.#spots.get(gramAt(signs, length - GRAM)) ?? []) {
        const size = at + GRAM
        if (size <= most || size > length || size >= Math.min(PIECE, form.length)) continue
        let same = 0
        while (same < at && signs[length - size + same] === form[same]) same++
        if (same === at) most = size
      }
      return most ? unescaped(text, places[length - most]!) : text.length
    }))
    if (until === text.length) return until
    // Not in the middle of what is hidden: cut in two, neither part may be long enough. A key can begin again inside itself.
    const found = this.#stretches(text, read)
    for (let i = found.length; i-- > 0;) if (found[i]!.first < until && found[i]!.last >= until) until = found[i]!.first
    return until
  }
  /** Only the signs that count, to look at together with what comes next. With the backslashes, for what is written out. */
  short(text: Buffer): Buffer {
    const { places, length, open } = bared(text)
    const until = open < 0 ? text.length : open
    const kept = Buffer.alloc(until)
    let size = 0
    for (let at = 0, next = 0; at < until; at++) {
      if (next < length && places[next] === at) next++
      else if (text[at] !== BACKSLASH) continue
      kept[size++] = text[at]!
    }
    return Buffer.concat([kept.subarray(Math.max(0, size - this.most), size), text.subarray(until)])
  }
  cleanText(text: string): string {
    if (this.none) return text
    const given = Buffer.from(text)
    const { ready } = this.clean(given)
    return ready === given ? text : ready.toString()
  }
  /** The same for every text in a value, which keeps its shape. */
  cleanAll<T>(value: T): T {
    if (typeof value === 'string') return this.cleanText(value) as T
    if (Array.isArray(value)) return value.map((each) => this.cleanAll(each)) as T
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, this.cleanAll(each)])) as T
    return value
  }
}

/** For text that comes in pieces. */
export class Cleaner {
  /** Asked each time, because a key can be added meanwhile. */
  #hider: () => Hider
  #held: Buffer = Buffer.alloc(0)
  /** How much of that has been shown, and is only kept to recognise a key that goes on. */
  #seen = 0
  constructor(hider: () => Hider) {
    this.#hider = hider
  }
  get waits(): boolean {
    return this.#held.length > this.#seen
  }
  /** What can be shown now. */
  add(text: Buffer): Buffer {
    const { ready, rest, seen } = this.#hider().clean(this.#held.length ? Buffer.concat([this.#held, text]) : text, true, this.#seen)
    this.#held = rest
    this.#seen = seen
    return this.#held.length > this.#hider().most ? Buffer.concat([ready, this.flush()]) : ready
  }
  /** Shows what was held back, but not the beginning of a key. After this it still `waits` when there is one. */
  most(): Buffer {
    const until = this.#hider().begins(this.#held)
    if (until === this.#held.length) return this.flush()
    if (until <= this.#seen) return Buffer.alloc(0)
    const { ready } = this.#hider().clean(this.#held.subarray(0, until), false, this.#seen)
    this.#seen = until
    return ready
  }
  /** Shows what was held back, and keeps only its signs, also when all of it was shown already. */
  flush(): Buffer {
    const ready = this.waits ? this.#hider().clean(this.#held, false, this.#seen).ready : Buffer.alloc(0)
    this.#held = this.#hider().short(this.#held)
    this.#seen = this.#held.length
    return ready
  }
}
