/**
 * Shows the terminal on the server and passes on what a person does. This runs in a sandboxed
 * frame: tickets, opening links and copying go through the page around it.
 */

/** @typedef {import('@xterm/xterm').Terminal} Terminal */
/** @typedef {{ status: 'off' | 'running' | 'stopping' | 'ended', run: number, begun: boolean, folder: string, installed: boolean, signedIn: boolean | null, setting: 'opening' | 'lost' | 'off' | 'on' | null }} State */

const lib = /** @type {any} */ (window)
const byId = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id))
const touch = matchMedia('(pointer: coarse)').matches
const around = (/** @type {object} */ message) => parent.postMessage(message, '*')

/** @type {Terminal} */
const terminal = new lib.Terminal({
  scrollback: 3000, fontSize: 14, fontFamily: 'ui-monospace, "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
  theme: { background: '#1b1b19', foreground: '#e9e7e1' },
  // Links with another text than their address.
  linkHandler: { activate: (/** @type {any} */ _, /** @type {string} */ url) => offer([url]) },
})
const fit = new lib.FitAddon.FitAddon()
terminal.loadAddon(fit)

/** @type {State | null} */
let state = null
/** This page was opened for Claude's setting about voice. */
let wantsSetting = false
/** The chat is on, and this is only for what it cannot do. */
let besides = false

const { tell, here } = lib.connection('terminal', {
  opened: () => {
    // Before the size, which is for the terminal that is shown.
    if (wantsSetting) tell({ type: 'setting' })
    shape()
  },
  receive: (/** @type {any} */ message) => receive(message),
  lost() {
    unsent()
    enable()
  },
  around: (/** @type {any} */ data) => {
    if (data.setting) wantsSetting = true
    besides = data.besides === true
    showBack()
    if (data.textSize) textSize(data.textSize)
  },
})
document.addEventListener('visibilitychange', () => { if (!document.hidden) shape() })

// --- what the server says ---

/** @param {any} message */
function receive(message) {
  const { type, data } = message
  if (type === 'state') {
    if (message.status !== 'running' || message.run !== state?.run) unsent()
    state = message
    show()
  }
  // In order: a write is done when the ones before it are.
  else if (type === 'screen') {
    terminal.write('', () => { terminal.reset(); terminal.resize(message.cols, message.rows) })
    terminal.write(data, () => shown(data.length))
  }
  else if (type === 'output') terminal.write(data, () => shown(data.length))
  else if (type === 'size') terminal.write('', () => terminal.resize(message.cols, message.rows))
  else if (type === 'said' && message.id === saying) {
    taken()
  }
  else if (type === 'held' && message.id === saying) {
    saying = 0
    if (message.full) notice('Not sent: too many messages are waiting.')
    else if (message.unknown) notice('Not sent: Claude does not say whether it is ready. If it stands ready above, you can send this anyway.',
      make('button', { type: 'button', onclick: () => sendIt(true) }, 'Send anyway'))
    else notice('Not sent: Claude is still starting, or asks something above. Answer that with the keys, then press Send again.')
    enable()
  }
  else if (type === 'unsure' && message.id === saying) {
    saying = 0
    notice(UNSURE)
    enable()
  }
  else if (type === 'stands') {
    if (message.id && message.id === saying) taken()
    notice('Your text is in Claude’s own box above, but not sent yet. Press the Enter key to send it.')
  }
  else if (type === 'waiting') { waiting = message.messages; asks = message.asks; showWaiting() }
  else if (type === 'changing' && message.id === changing?.id) {
    const { words } = /** @type {{ words: string }} */ (changing)
    changing = null
    if (message.text === null) notice('This message is no longer waiting. Look above.')
    else putBack(words)
  }
  else if (type === 'back') {
    putBack(message.text)
    notice(message.why === 'unsure' ? UNSURE : message.why === 'signed out'
      ? 'Not sent: the device this was written on has been signed out. The text is back in the box.'
      : 'Not sent: Claude stopped before it got this message. It is back in the box.')
  }
  else if (type === 'problem') { problem.textContent = message.text; show() }
}
/** @param {number} bytes */
function shown(bytes) {
  tell({ type: 'shown', bytes })
  lookForLinks()
}

// --- the state, and the buttons that change it ---

/** @param {string} tag @param {Record<string, any>} [properties] @param {...(Node | string)} children @returns {any} */
function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties)
  element.append(...children)
  return element
}
const problem = make('p', { className: 'message', role: 'alert' })
/** @param {string} label @param {{ type: string, goOn?: boolean }} message */
const button = (label, message, className = '') => make('button', {
  type: 'button', className,
  onclick: () => {
    problem.textContent = ''
    // Already in the shape it gets, so that Claude starts at the right size.
    if (message.type === 'start') { arrange(true); shape() }
    tell({ run: state?.run, ...message })
  },
}, label)

function show() {
  if (!state) return
  const { status, begun, folder, installed, signedIn, run } = state
  const busy = status === 'running' || status === 'stopping'
  byId('status').textContent = !installed ? 'Claude is not installed'
    : { off: 'Claude is not running', running: 'Claude is running', stopping: 'Stopping…', ended: 'Claude has stopped' }[status]
  byId('stop').hidden = byId('again').hidden = status !== 'running' || Boolean(state.setting)
  arrange(busy)
  if (!busy) byId('terminal').hidden = run === 0
  enable()
  showSetting()
  if (busy) problem.textContent = ''
  else byId('panel').replaceChildren(...(installed ? startPanel(begun, signedIn, folder) : installPanel()))
  lookForLinks()
  shape()
}

const SETTING = {
  opening: 'Opening the settings of Claude Code…',
  lost: 'Go to the setting yourself: type /config and Enter, then the word voice, and press ↓ until the line “Voice requests while locked” is chosen. Space turns it on.',
  off: 'This is Claude Code’s own setting “Voice requests while locked”. Read what Claude says about it below. Space turns it on.',
  on: 'It is on. In a call, Claude now does what you ask. Space turns it off again.',
}
/** The key that turns it on is only ever pressed by the person: here or on the keyboard. */
function showSetting() {
  const setting = state?.setting
  byId('setting').hidden = !setting
  showBack()
  if (!setting) return
  const words = state?.status === 'ended' ? 'Claude has stopped. Go back, and open the setting again.' : SETTING[setting]
  if (byId('setting').querySelector('p').textContent !== words) byId('setting').querySelector('p').textContent = words
  byId('space').hidden = setting === 'opening' || state?.status !== 'running'
  byId('space').className = setting === 'on' ? '' : 'main'
  byId('back').className = setting === 'on' ? 'main' : ''
  byId('say').hidden = setting !== 'lost'
  byId('panel').hidden = true
}
byId('space').onclick = () => tell({ type: 'input', run: state?.run, data: ' ' })
byId('back').onclick = byId('to-chat').onclick = () => around({ go: 'chat' })
/** One way back: beside the setting it has a button of its own. */
function showBack() { byId('to-chat').hidden = !besides || !byId('setting').hidden }

/** @param {boolean} busy */
function arrange(busy) {
  byId('terminal').hidden = !busy
  byId('terminal').classList.toggle('ended', !busy)
  byId('input').hidden = !busy
  byId('panel').hidden = busy
}

/** @param {boolean} begun @param {boolean | null} signedIn @param {string} folder */
function startPanel(begun, signedIn, folder) {
  const input = make('input', { value: folder, autocomplete: 'off', autocapitalize: 'off', spellcheck: false })
  const choose = make('button', { type: 'button', onclick: () => {
    problem.textContent = ''
    tell({ type: 'folder', run: state?.run, path: input.value })
  } }, 'Use this folder')
  return [
    ...(signedIn === false ? [make('p', {}, make('strong', {}, 'Claude is not signed in yet.'),
      ` Press ${begun ? 'Continue' : 'Start'}. Claude then asks you to sign in with your own Claude account. When its link appears, a button to open it comes with it. If Claude then shows you a code, type it in the box at the bottom and press Send.`)] : []),
    make('p', {}, make('strong', {}, 'Claude may do things without asking you first.'),
      ' That is so in auto mode, in which a new Claude may start. If Claude asks whether to turn on auto mode, "Yes" is already selected: choose "No" if you want to be asked first.'),
    problem,
    make('div', { className: 'row' }, ...(begun
      ? [button('Continue', { type: 'start', goOn: true }, 'main'), button('Start new', { type: 'start' })]
      : [button('Start', { type: 'start' }, 'main')])),
    make('p', { className: 'soft' }, make('br'), 'Claude keeps working when you close this page. When home base itself restarts, Claude stops; Continue goes on with your last conversation.'),
    make('details', {}, make('summary', {}, `Works in ${folder}`),
      make('p', { className: 'soft' }, 'Claude can see and change files here, run commands and use the internet. Whether it asks first depends on your own setting in Claude. The line at the bottom of its screen says which mode it is in; Shift+Tab changes it. The first time, it also asks whether you trust this folder: choose yes with ↓ and Enter.'),
      make('label', {}, 'Folder', input), choose),
  ]
}
function installPanel() {
  return [
    make('p', {}, 'Claude is not installed for the account that runs home base. On that machine, in a terminal of that account, run:'),
    make('pre', {}, 'curl -fsSL https://claude.ai/install.sh | bash'),
    make('p', {}, 'Then come back here.'),
    problem,
    make('div', { className: 'row' }, button('Look again', { type: 'look' }, 'main')),
  ]
}

/** @param {string} question @param {string} yes @param {object} message */
function askFirst(question, yes, message) {
  const run = state?.run
  const dialog = make('dialog', {}, make('p', {}, question), make('div', { className: 'row' },
    make('button', { type: 'button', className: 'main', onclick: () => { dialog.close(); tell({ run, ...message }) } }, yes),
    make('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel')))
  dialog.onclose = () => dialog.remove()
  document.body.append(dialog)
  dialog.showModal()
}
byId('stop').onclick = () => askFirst('Stop Claude? What it is doing now is cut off. You can continue the conversation later.', 'Stop Claude', { type: 'stop' })
byId('again').onclick = () => askFirst('Start over with an empty conversation? What Claude is doing now is cut off.', 'Yes, start over', { type: 'again' })

// --- size: the terminal has the size of the device that was used last ---

function shape() {
  if (document.hidden || byId('terminal').hidden || !byId('terminal').clientHeight) return
  const size = fit.proposeDimensions()
  if (size?.cols && size.rows) tell({ type: 'size', cols: size.cols, rows: size.rows })
}
/** @type {any} */
let shaping
new ResizeObserver(() => { clearTimeout(shaping); shaping = setTimeout(shape, 100) }).observe(byId('terminal'))
addEventListener('pointerdown', shape, true)
addEventListener('focus', shape)

/** @param {number} size */
function textSize(size) {
  terminal.options.fontSize = Math.min(28, Math.max(9, size))
  shape()
}
/** @param {number} by */
const resizeText = (by) => () => {
  textSize((terminal.options.fontSize ?? 14) + by)
  around({ textSize: terminal.options.fontSize })
}
byId('smaller').onclick = resizeText(-1)
byId('larger').onclick = resizeText(1)

// --- typing ---

const text = /** @type {HTMLTextAreaElement} */ (byId('text'))
let saying = 0
let said = 0
const UNSURE = 'Your message may not have arrived. Look above before you send it again.'
/** @typedef {{ id: number, text: string, why: 'busy' | 'interrupted' | 'error' | 'question' | 'draft', sending: boolean }} Waiting */
/** @type {Waiting[]} */
let waiting = []
let asks = false
/** Asked back to change it, and not here yet. @type {{ id: number, words: string } | null} */
let changing = null
const WHY = {
  busy: 'Will be sent when Claude is done:',
  interrupted: 'Not sent, because Claude was stopped:',
  error: 'Not sent, because Claude ran into an error:',
  question: 'Not sent, because Claude asked something:',
  draft: 'Not sent, because there is other text in Claude’s own box:',
}
function showWaiting() {
  const off = !here()
  byId('waiting').replaceChildren(...waiting.map(({ id, text: words, why, sending }) => {
    const does = (/** @type {string} */ label, /** @type {() => void} */ onclick, no = false) =>
      make('button', { type: 'button', onclick, disabled: off || sending || no }, label)
    return make('div', {},
      make('p', { className: 'soft' }, sending ? 'Sending:' : why === 'busy' && asks ? 'Claude asks something above. This is sent after your answer, when Claude is done:' : WHY[why]),
      make('p', { className: 'words' }, words),
      make('div', { className: 'row' },
        does('Change', () => { if (!changing) { changing = { id, words }; tell({ type: 'change', run: state?.run, id }) } }),
        does('Cancel', () => tell({ type: 'cancel', run: state?.run, id })),
        does(why === 'busy' ? 'Send now (interrupts Claude)' : 'Send now', () => tell({ type: 'now', run: state?.run, id }), asks)))
  }))
}
/** The server has the text, or Claude has. */
function taken() {
  saying = 0
  text.value = returned = ''
  grow()
  enable()
}
/** What came back last, as it stands at the top of the box. */
let returned = ''
/** In the box again: after what came back before it, before what was typed since. @param {string} words */
function putBack(words) {
  if (!`${text.value}\n`.startsWith(`${returned}\n`)) returned = ''
  const since = returned ? text.value.slice(returned.length + 1) : text.value
  returned = [returned, words].filter(Boolean).join('\n')
  text.value = [returned, since].filter(Boolean).join('\n')
  grow()
  text.focus()
}
function enable() {
  const off = !here() || state?.status !== 'running'
  for (const each of document.querySelectorAll('#keys [data-key], #say button, #stop, #again, #panel button'))
    /** @type {HTMLButtonElement} */ (each).disabled = off || (saying > 0 && each.matches('#say button'))
  for (const each of document.querySelectorAll('#panel button')) /** @type {HTMLButtonElement} */ (each).disabled = !here()
  text.readOnly = saying > 0
  showWaiting()
}
function grow() {
  text.style.height = 'auto'
  text.style.height = `${text.scrollHeight + 2}px`
}
text.oninput = grow
/** The connection went, or Claude stopped, before the server said it had it. */
function unsent() {
  if (changing) {
    putBack(changing.words)
    changing = null
    notice(UNSURE)
  }
  if (!saying) return
  saying = 0
  notice(UNSURE)
}
/** @param {string} words @param {...Node} more */
function notice(words, ...more) {
  byId('unsent').replaceChildren(words, ' ', ...more)
  byId('unsent').hidden = false
}
// Buttons and not forms, which the sandbox does not allow.
const send = byId('say').querySelector('button')
send.onclick = () => sendIt(false)
/** @param {boolean} anyway */
function sendIt(anyway) {
  if (saying || !here() || state?.status !== 'running') return
  saying = ++said
  byId('unsent').hidden = true
  terminal.scrollToBottom()
  tell({ type: 'say', run: state.run, data: text.value, id: saying, ...(anyway && { anyway }) })
  enable()
}
text.onkeydown = (event) => {
  // On a phone, Enter makes a new line.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || touch) return
  event.preventDefault()
  send.click()
}
text.onfocus = () => around({ typing: true })
text.onblur = () => around({ typing: false })

/** @type {Record<string, string>} */
const KEYS = { Escape: '\x1b', Enter: '\r', Tab: '\t', ShiftTab: '\x1b[Z', CtrlC: '\x03' }
/** @type {Record<string, string>} */
const ARROWS = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D' }
for (const each of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#keys button'))) {
  // Keeps the text box in use, and with it the phone's keyboard open.
  each.onpointerdown = each.onmousedown = (event) => event.preventDefault()
  const { key } = each.dataset
  if (key) each.onclick = () => {
    const arrow = ARROWS[key]
    tell({ type: 'input', run: state?.run, data: arrow ? `\x1b${terminal.modes.applicationCursorKeysMode ? 'O' : '['}${arrow}` : KEYS[key] })
  }
}

terminal.open(byId('terminal'))
// A tap on the terminal is a click in the program, and must not open the phone's keyboard.
if (touch && terminal.textarea) terminal.textarea.inputMode = 'none'
terminal.onData((data) => {
  // The server's copy answers what programs ask the terminal; ours stays quiet.
  if (/^\x1b(\[\??[\d;]*(R|n|c|\$y)|\[>[\d;]*c|\][\d;]+;rgb:|P)/.test(data)) return
  tell({ type: 'input', run: state?.run, data })
})

// --- scrolling with a finger ---

let lastY = 0
let rest = 0
byId('terminal').addEventListener('touchstart', (/** @type {TouchEvent} */ event) => { lastY = event.touches[0]?.clientY ?? 0; rest = 0 }, { passive: true })
byId('terminal').addEventListener('touchmove', (/** @type {TouchEvent} */ event) => {
  const finger = event.touches[0]
  if (!finger) return
  const line = (terminal.element?.querySelector('.xterm-screen')?.clientHeight ?? 0) / terminal.rows || 17
  rest += (lastY - finger.clientY) / line
  lastY = finger.clientY
  const lines = Math.trunc(rest)
  if (!lines) return
  rest -= lines
  if (terminal.modes.mouseTrackingMode === 'none' && terminal.buffer.active.type === 'normal') return terminal.scrollLines(lines)
  // The program scrolls by itself: tell it what a mouse wheel would.
  for (let i = 0; i < Math.abs(lines); i++) terminal.element?.querySelector('.xterm-screen')?.dispatchEvent(new WheelEvent('wheel', {
    deltaY: Math.sign(lines), deltaMode: 1, clientX: finger.clientX, clientY: finger.clientY, bubbles: true, cancelable: true,
  }))
}, { passive: true })

// --- links and text, given to the page around us ---

/** @param {number} from @param {number} to Lines of the screen as text, with wrapped lines joined. */
function lines(from, to) {
  const buffer = terminal.buffer.active
  /** @type {string[]} */
  const found = []
  for (let i = from; i < to; i++) {
    const line = buffer.getLine(i)
    if (!line) continue
    const content = line.translateToString(true)
    if (line.isWrapped && found.length) found[found.length - 1] += content
    else found.push(content)
  }
  return found
}
/** Programs also break long links themselves, at the edge of the screen. */
function linksOnScreen() {
  const buffer = terminal.buffer.active
  const from = buffer.viewportY
  // A long link can begin above what is in view.
  let start = from
  while (start > Math.max(0, from - 200) && buffer.getLine(start - 1)?.translateToString(true).length === terminal.cols) start--
  let all = ''
  let full = false
  for (let i = start; i < from + terminal.rows; i++) {
    const content = buffer.getLine(i)?.translateToString(true) ?? ''
    all += (full && /^[^\s]/.test(content) ? '' : '\n') + content
    full = content.length === terminal.cols
  }
  return [...new Set((all.match(/https?:\/\/[^\s<>"'`│|]+/g) ?? []).map((url) => url.replace(/[.,;:!?)\]}]+$/, '')))].filter(isLink)
}
/** @param {string} url */
function isLink(url) {
  try { return /^https?:$/.test(new URL(url).protocol) } catch { return false }
}
/** @param {string[]} links */
const offer = (links) => around({ show: 'links', links })
/** @type {any} */
let looking
function lookForLinks() {
  // At most a few times a second, also while output keeps coming.
  looking ??= setTimeout(() => {
    looking = undefined
    const links = state?.run && state.status === 'running' ? linksOnScreen() : []
    byId('link').hidden = links.length === 0
    byId('link').querySelector('span').textContent = links.length === 1 ? `Link: ${new URL(links[0] ?? '').host}` : `${links.length} links`
    byId('link').querySelector('button').onclick = () => offer(links)
  }, 200)
}
terminal.onScroll(lookForLinks)
byId('copy').onclick = () => {
  const { length } = terminal.buffer.active
  around({ show: 'text', text: lines(Math.max(0, length - 3000), length).join('\n').trimEnd() })
}
