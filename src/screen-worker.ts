/**
 * The copy of the terminal itself, in a thread of its own: see screen.ts. The only file that
 * knows the terminal library on the server.
 */
import { parentPort, workerData } from 'node:worker_threads'
import serialize from '@xterm/addon-serialize'
import headless from '@xterm/headless'
import type { Reply, Request } from './screen.ts'
import { Status, UNDERSTOOD } from './status.ts'

const SCROLLBACK = 3000
/** The page uses the same colours. Programs ask for them to choose readable ones. */
const COLORS = { foreground: '#e9e7e1', background: '#1b1b19' }

/** Settings a program can make that the library leaves out of a copy: the cursor, and how the mouse is reported. */
const EXTRA_MODES = [25, 1006, 1016]

const modes = new Map<number, boolean>()
const terminal = new headless.Terminal({ ...workerData, scrollback: SCROLLBACK, allowProposedApi: true })
const serializer = new serialize.SerializeAddon()
terminal.loadAddon(serializer as any)
const reply = (message: Reply) => parentPort!.postMessage(message)
/** Replies to what a program asks its terminal. Pages do not answer, or there would be several. */
const answer = (data: string) => reply({ answer: data })
terminal.onData(answer)
for (const [final, on] of [['h', true], ['l', false]] as const) {
  terminal.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
    for (const mode of params) if (typeof mode === 'number' && EXTRA_MODES.includes(mode)) modes.set(mode, on)
    return false
  })
}
for (const [code, color] of [[10, COLORS.foreground], [11, COLORS.background]] as const) {
  terminal.parser.registerOscHandler(code, (data) => {
    if (data !== '?') return false
    answer(`\x1b]${code};rgb:${color.match(/[^#]{2}/g)!.map((part) => part + part).join('/')}\x1b\\`)
    return true
  })
}
const status = new Status()
terminal.parser.registerOscHandler(7501, (body) => {
  const doing = body === '?' ? null : status.report(body)
  if (body === '?') answer(UNDERSTOOD)
  if (doing) reply({ doing })
  return true
})

/** Everything needed to draw the same in an empty terminal of the same size. */
const copy = () => ({
  cols: terminal.cols, rows: terminal.rows,
  data: serializer.serialize() + [...modes].map(([mode, on]) => `\x1b[?${mode}${on ? 'h' : 'l'}`).join(''),
})

function beforeCursor(): string {
  const { active } = terminal.buffer
  const row = active.baseY + active.cursorY
  let text = ''
  for (let i = Math.max(0, row - 8); i <= row; i++)
    text += active.getLine(i)?.translateToString(true, 0, i === row ? active.cursorX : undefined) + '\n'
  return text
}
function all(): string {
  const { active } = terminal.buffer
  return Array.from({ length: terminal.rows }, (_, i) => active.getLine(active.baseY + i)?.translateToString(true) ?? '').join('\n').trimEnd()
}

// One reply for each request, in the same order: a write is done when the ones before it are.
parentPort!.on('message', ({ data = '', size, wantsCopy, wantsText }: Request) => terminal.write(data, () => {
  if (size) terminal.resize(size.cols, size.rows)
  reply({ paste: terminal.modes.bracketedPasteMode, ...(wantsCopy && { copy: copy() }), ...(wantsText && { text: wantsText === 'all' ? all() : beforeCursor() }) })
}))
