/**
 * The chat. What it shows is the server's record; a page keeps only what is being typed. It runs
 * in a sandboxed frame: tickets, opening links, copying and keeping a draft go through the page around it.
 */

/** @typedef {{ question: string, header: string, many: boolean, options: { label: string, description: string }[] }} Question */
/** @typedef {{ again?: number[], go?: string, unsure?: true, id: number, place: number, seq: number, kind: 'user' | 'claude' | 'thought' | 'tool' | 'ask' | 'note' | 'file' | 'page' | 'key' | 'gone', name: string, about: string, path: string, why?: string, text: string, at?: number, took?: number, spoken?: true, asked?: true, state: string, title: string, claudeSays: string, helper?: string, detail: string, output: string, card?: string, rule: string, files?: import('./files.js').ChatFile[], questions: Question[], answers: string[] }} Item */
/** @typedef {{ conversation: { id: string, title: string, archived: boolean } | null, group: { id: string, name: string }, folder: string, model: import('./model.js').Chosen, doing: string, call: boolean, afterCall: boolean, waits: { about: string, lasts: number }, mode: string, work: import('./work.js').Work[], team: boolean, worked: boolean, installed: boolean, signedIn: boolean | null }} State */

const lib = /** @type {any} */ (window)
const byId = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id))
const touch = matchMedia('(pointer: coarse)').matches
const around = (/** @type {object} */ message) => parent.postMessage(message, '*')
/** @param {string} tag @param {Record<string, any>} [properties] @param {...(Node | string)} children @returns {any} */
function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties)
  element.append(...children)
  return element
}
/** @param {string} label @param {() => void} onclick */
const button = (label, onclick, className = '') => make('button', { type: 'button', className, onclick }, label)
/** Not randomUUID, which browsers keep from pages that they do not call secure. */
function newId() {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-8$4-$5')
}

/** @type {State | null} */
let state = null
/**
 * Where the person is. A press on a tab changes this at once, and nothing the server says does,
 * except the first time. So what is typed, sent or put back always has one owner.
 * Undefined: the server chooses. Null: a new one. @type {string | null | undefined}
 */
let current
/** Whether what stands on the page is of `current`. */
let loaded = false
/** For a new one: the group it was begun in. @type {string | undefined} */
let into
/** Where to show it, once it is here. @type {{ item: number, words: string } | null} */
let found = null
/** The newest change we have of it. */
let newest = 0
/** Drawn: whether the element is of the item as it is now. @typedef {{ item: Item, element: any, drawn: boolean, later?: any }} Entry */
/** @type {Map<number, Entry>} */
const shown = new Map()

const { tell, here } = lib.connection('chat', {
  opened() {
    asked = false
    // An answer that was lost on the way can be given again.
    for (const id of replied) { const entry = shown.get(id); if (entry) entry.drawn = false }
    replied.clear()
    layOut()
    // Whether these had arrived we do not know; the server does. First, because one can be the start of what we ask for.
    for (const [key] of drafts.unheard()) say(key, true)
    askFor(true)
  },
  receive: (/** @type {any} */ message) => receive(message),
  lost() {
    cards.lost()
    showState()
    enable()
  },
  // With the first ticket: what was being typed here before.
  around(/** @type {any} */ data) {
    if (data.voice) return dictate.receive(data.voice)
    if (typeof data.showAway === 'boolean') groups.begin(data.showAway)
    if (!data.drafts || kept) return
    kept = true
    drafts.load(data.drafts)
    showDraft()
  },
})

// --- what the server says ---

/** @param {any} message */
function receive(message) {
  if (message.type === 'state') {
    if (current !== undefined && (message.conversation?.id ?? null) !== current) return
    state = message
    if (current === null) into = message.group.id
    showState()
  }
  else if (message.type === 'items') {
    const { conversation, items, all, earlier, gone, missed } = message
    if (current !== undefined && (gone ?? conversation) !== current) return
    if (gone && !drafts.of(place()).sent) {
      // What was typed waits there with it, as it can come back.
      if (gone === deleted) return go(null)
      const typed = drafts.some(place())
      anew(gone)
      return notice(`This conversation is not there any more: it was deleted elsewhere.${typed ? ' What you typed stands in a new one, and goes when you press Send.' : ''}`)
    }
    // What is still on its way gets an answer of its own.
    if (gone && state) state = { ...state, conversation: null, doing: 'idle', call: false, afterCall: false, mode: '', work: [], team: false, worked: false }
    if (all) {
      if (current === undefined) {
        drafts.move('', conversation ?? 'new')
        attached.move('', conversation ?? 'new')
        dictate.moved('', conversation ?? 'new')
        current = conversation
        showDraft()
      }
      setLoaded(true)
      newest = 0
      // What has not changed keeps its place on the page.
      const still = new Set(items.map((/** @type {Item} */ { id }) => id))
      for (const id of shown.keys()) if (!still.has(id)) shown.delete(id)
      byId('earlier').hidden = !message.more
      asked = false
    } else if (!loaded) return
    if (earlier) {
      byId('earlier').hidden = items.length < 150
      asked = false
    }
    for (const item of items) put(item)
    layOut()
    settle()
    // Only what is new to who looks on: not after a reload, or a connection that was away.
    if (!all && !earlier) for (const item of items) if (item.kind === 'page') pane.arrived(item, !missed)
    if (all) { toEnd(); seen(); jump() }
    reachBack()
    showState()
  }
  else if (message.type === 'add') {
    const entry = shown.get(message.item)
    if (!entry) return
    // A piece is missing: ask for the whole.
    if (entry.item.text.length !== message.at) return tell({ type: 'open', again: true, conversation: current, since: 0 })
    entry.item.text += message.text
    entry.drawn = false
    entry.later ??= setTimeout(() => {
      entry.later = undefined
      elementOf(entry)
      settle()
    }, 80)
  }
  else if (message.type === 'said') {
    drafts.said(message.conversation, message.id)
    if (message.conversation === current) showDraft()
  }
  else if (message.type === 'refused') refused(message)
  else if (message.type === 'deleted' && message.forGood) drafts.drop(message.conversation)
  // What is still on its way gets an answer of its own.
  else if (message.type === 'deleted' && drafts.some(message.conversation) && !drafts.of(message.conversation).sent) {
    const here = message.conversation === place()
    anew(message.conversation)
    if (!here && current === null) showDraft()
    notice(`${here ? 'This' : 'Another'} conversation is not there any more: it was deleted elsewhere. What you typed in it stands in a new one, and goes when you press Send.`)
  }
  else if (message.type === 'late') {
    if (message.conversation === current) notice('Claude has read this message already.')
  }
  else if (message.type === 'back') putBack(message.conversation, message.text, message.files)
  else if (message.type === 'groups') {
    groups.set(message.groups)
    seen()
    if (begun && groups.has(begun)) {
      const id = begun
      begun = ''
      if (current !== null) return
      drafts.move('new', id)
      attached.move('new', id)
      go(id)
    }
  }
  else if (message.type === 'card' || message.type === 'card-result') cards.receive(message)
  else if (message.type === 'overview') pane.receive(message)
  else if (message.type === 'models') model.choose(message.models)
  else if (message.type === 'folders') folder.choose(message.folders)
  else if (message.type === 'folder') folder.told(message)
  else if (message.type === 'tools') groups.toolsDialog(message.servers)
  else if (message.type === 'allowed') groups.allowedDialog(message.rules)
  else if (message.type === 'usage') groups.usageDialog(message.usage)
  else if (message.type === 'found') groups.found(message)
  else if (message.type === 'archived') groups.archiveDialog(message.conversations, message.group)
  else if (message.type === 'thrown') groups.thrown(message.all)
}
/** @param {Item} item */
function put(item) {
  newest = Math.max(newest, item.seq)
  const entry = shown.get(item.id)
  if (item.kind === 'gone') return shown.delete(item.id)
  if (entry?.item.seq === item.seq && entry.item.text === item.text) return
  if (entry) Object.assign(entry, { item, drawn: false })
  else shown.set(item.id, { item, element: null, drawn: false })
}
/** @param {Entry} entry */
function elementOf(entry) {
  if (entry.drawn) return entry.element
  /** @type {any} */
  let fresh
  try {
    fresh = /** @type {(item: Item) => any} */ (DRAW[entry.item.kind])(entry.item)
  } catch (error) {
    // One that cannot be drawn must not take the rest along. Seen with text nested thousands deep.
    console.error(error)
    fresh = make('div', { className: 'plain' }, entry.item.text ?? entry.item.title ?? '')
  }
  const old = entry.element
  if (old?.open) fresh.open = true
  // Parts of an answer that the person opened or closed while it was still being written.
  const parts = old?.querySelectorAll('details') ?? []
  if (entry.item.kind === 'claude') fresh.querySelectorAll('details').forEach((/** @type {any} */ part, /** @type {number} */ i) => { if (parts[i]) part.open = parts[i].open })
  if (old?.isConnected) old.replaceWith(fresh)
  if (anchor && anchor.element === old) anchor.element = fresh
  entry.drawn = true
  return entry.element = fresh
}
/** Steps after each other are one closed line. What is in it is only made when it is opened. @type {Map<number, any>} */
let folded = new Map()
/** @param {Entry[]} steps */
function groupOf(steps) {
  const key = /** @type {Entry} */ (steps[0]).item.id
  const group = folded.get(key) ?? make('details', { className: 'steps' }, make('summary'), make('div'))
  const [summary, inside] = group.children
  const count = (/** @type {string} */ state) => steps.filter(({ item }) => item.state === state).length
  const busy = steps.findLast(({ item }) => item.state === 'running')
  const n = steps.filter(({ item }) => item.kind === 'tool').length
  const took = reading.lasted(reading.together(steps.map(({ item }) => item)))
  const failed = count('failed')
  summary.replaceChildren(make('b', { ariaHidden: 'true' }, busy ? '•' : '✓'),
    make('span', {}, busy ? `${busy.item.claudeSays || busy.item.title} (step ${n})` : `${n ? `${n} step${n > 1 ? 's' : ''}` : 'Thought'}${failed ? `, ${failed} failed` : ''}`), ...(took && !busy ? [make('time', {}, took)] : []))
  group.classList.toggle('running', Boolean(busy))
  const fill = () => { if (group.open) inOrder(inside, steps.map(elementOf)) }
  group.ontoggle = fill
  fill()
  return group
}
const isStep = (/** @type {Item | undefined} */ item) => item?.kind === 'thought' || (item?.kind === 'tool' && !item.card)
function layOut() {
  // Waiting messages last. What was simply allowed is seen from what Claude did.
  const order = (/** @type {Entry} */ { item: { kind, state, place } }) => (kind === 'user' && state === 'waiting' ? 1e15 : 0) + place
  const entries = [...shown.values()].filter(({ item }) => item.kind !== 'ask' || (item.state !== 'open' && (item.state !== 'yes' || item.questions.length))).sort((a, b) => order(a) - order(b))
  /** @type {any[]} */
  const rows = []
  const now = new Map()
  /** @type {number | undefined} */
  let before
  for (let i = 0; i < entries.length; i++) {
    const { at, state } = /** @type {Entry} */ (entries[i]).item
    if (state !== 'waiting') {
      rows.push(...reading.line(before, at))
      before = at ?? before
    }
    let end = i
    while (isStep(entries[end]?.item)) end++
    if (end - i > 1) {
      const steps = entries.slice(i, end)
      const group = groupOf(steps)
      now.set(steps[0]?.item.id, group)
      rows.push(group)
      i = end - 1
    } else rows.push(elementOf(/** @type {Entry} */ (entries[i])))
  }
  folded = now
  inOrder(byId('items'), rows)
  showAsk()
}
/** Touches only what is not where it should be. @param {any} box @param {any[]} rows */
function inOrder(box, rows) {
  const wanted = new Set(rows)
  for (const each of [...box.children]) if (!wanted.has(each)) each.remove()
  rows.forEach((row, i) => { if (box.children[i] !== row) box.insertBefore(row, box.children[i] ?? null) })
}

// --- the kinds of items ---

const links = (/** @type {string} */ url) => around({ show: 'links', links: [url] })
const copy = (/** @type {string} */ words) => around({ show: 'text', text: words })
const reading = lib.chatReading({ make, button, copy, items: byId('items'), quote: byId('quote'),
  // On lines of its own, or it is no quotation.
  write: (/** @type {string} */ words) => write(`${/[^\n]$/.test(text.value.slice(0, text.selectionEnd)) ? '\n\n' : ''}${words}`) })
const timed = (/** @type {number | undefined} */ took) => { const words = reading.lasted(took); return words ? [make('time', {}, words)] : [] }
/** Of a message that Claude has not read yet: when it will. */
const waits = () => inCall() ? 'Goes after the call' : state?.afterCall ? 'Goes when what still runs from the call is over. Stop, or the list above the box, ends that' : state?.doing === 'starting' ? 'Not read yet: Claude is starting' : 'Not read yet. Claude reads it between two steps'
/** @type {Record<string, (item: Item) => any>} */
const DRAW = {
  user({ id, at, text: words, files, spoken: aloud, asked: request, state, unsure }) {
    const act = (/** @type {string} */ type, more = {}) => here() ? tell({ type, conversation: current, item: id, ...more }) : notice('No connection. Try again when it is back.')
    const change = button('Change', () => act('cancel', { change: true }))
    const remove = button('Remove', () => act('cancel'))
    return make('div', { className: `user ${state}` }, ...(files ?? []).map(attached.card), ...(words ? [make('div', { className: 'bubble' }, words)] : []),
      ...(state === 'waiting' ? [make('p', { className: 'soft' }, waits()), make('div', { className: 'row' }, change, remove)] : []),
      ...(aloud ? [make('p', { className: 'soft spoken' }, ...(request ? ['Asked in a call'] : ['Said in a call ', button('Send as message', () => write(words))]))] : []),
      ...(state === 'sent' ? [reading.foot(words, at)] : []),
      ...(state === 'unsent' ? [make('p', { className: 'soft' }, unsure ? 'Home base stopped before Claude said that it has this message. Claude may have read it. Look what it did before you send it again' : 'Not sent'), make('div', { className: 'row' }, button(unsure ? 'Send again' : 'Send', () => act('again'), 'main'), change, remove)] : []))
  },
  claude: ({ at, text: words, spoken: aloud, state }) => make('div', { className: 'claude' }, ...lib.markdown(words, state !== 'writing', links, copy),
    ...(state === 'cut' ? [make('p', { className: 'cut' }, 'Cut off here.')] : []), ...(aloud ? [make('p', { className: 'soft spoken' }, 'Said in a call')] : []),
    ...(state === 'writing' ? [] : [reading.foot(words, at)])),
  thought: ({ text: words, took }) => make('details', { className: 'tool thought' }, make('summary', {}, make('b', { ariaHidden: 'true' }, '…'), make('span', {}, 'Thought'), ...timed(took)),
    make('div', {}, ...lib.markdown(words, true, links, copy))),
  tool: ({ id, title: ours, claudeSays, detail, output, card, state, took }) => {
    const title = claudeSays || ours
    const [mark, words] = { running: ['•', 'busy'], done: ['✓', 'done'], failed: ['✕', 'failed'], stopped: ['–', 'stopped'] }[state] ?? ['', '']
    const sign = make('b', {}, mark ?? '')
    sign.setAttribute('aria-label', words)
    const line = make('details', { className: `tool ${state}` },
      make('summary', {}, sign, make('span', {}, title, detail && !detail.includes('\n') && detail.length < 200 ? `: ${detail}` : ''), ...timed(took)),
      ...(detail ? [make('pre', {}, detail)] : []), ...(output ? [make('pre', {}, output)] : []))
    return card ? make('div', { className: 'shows' }, line, cards.button(id, current, card)) : line
  },
  ask: (item) => item.state === 'open' ? (item.questions.length ? questionCard(item) : permissionCard(item)) : answered(item),
  file: (item) => attached.handed(item),
  page: (item) => pane.card(item),
  key: ({ id, name, about, state }) => state !== 'open' ? make('div', { className: 'answered' }, state === 'done' ? `The key ${name} is saved` : `No key ${name}`)
    : make('div', { className: 'ask' }, make('h2', {}, `Claude asks for a key: ${name}`), ...(about ? [make('p', {}, about)] : []),
      make('p', { className: 'soft' }, 'You enter it on a page of home base. Claude can use it, and does not read it.'),
      make('div', { className: 'row' }, button('Enter the key', () => around({ needsKey: { name, about } }), 'main'), button('Not now', () => tell({ type: 'no-key', conversation: current, item: id })))),
  note: ({ id, text: words, again, go }) => make('div', { className: 'note' }, words, ...(go === 'terminal' ? [make('div', { className: 'row' }, openTerminal())] : []), ...(again ? [make('div', { className: 'row' }, button(again.length > 1 ? `Send my ${again.length} messages again` : 'Send my message again',
    () => here() ? tell({ type: 'again', conversation: current, item: id }) : notice('No connection. Try again when it is back.'), 'main'))] : [])),
}
/** @param {Item} item */
function answered({ title, questions, answers, state }) {
  if (state === 'gone') return make('div', { className: 'answered' }, `Not answered: ${questions[0]?.question ?? title}`)
  if (questions.length) return make('div', { className: 'answered' }, ...(state === 'no' ? [`Not answered: ${questions[0]?.question}`]
    : questions.map(({ question }, i) => make('p', {}, `${question} `, make('strong', {}, answers[i] ?? '')))))
  return make('div', { className: 'answered' }, `${{ always: 'Allowed from now on', no: 'Not allowed' }[state]}: ${title}`)
}
/** Cards that were answered here, while the server has not said so yet. @type {Set<number>} */
const replied = new Set()
const isAsking = (/** @type {Entry} */ { item }) => item.kind === 'ask' && item.state === 'open'
/** Under what Claude says, where nothing scrolls away: the question that waits longest. */
const asks = /** @type {HTMLElement} */ (byId('asks'))
function showAsk() {
  const open = [...shown.values()].filter(isAsking).sort((a, b) => a.item.place - b.item.place)
  inOrder(asks, [...open.slice(0, 1).map(elementOf), ...(open.length > 1 ? [asks.querySelector('.after') ?? make('p', { className: 'after soft' })] : [])])
  const after = asks.querySelector('.after')
  if (after) after.textContent = `And ${open.length - 1} more after this`
  asks.hidden = !open.length
  cards.asking(open.length > 0)
  if (open.length && !watching) watch()
}
/** Per open question, what to look at before each picture that is drawn. @type {WeakMap<any, () => void>} */
const looks = new WeakMap()
let watching = 0
function watch() {
  const card = asks.querySelector('.ask')
  looks.get(card)?.()
  watching = card ? requestAnimationFrame(watch) : 0
}
/**
 * An answer counts only once its buttons have stood still in sight for a moment, so that none comes
 * up under a finger, whatever moved it. And what says yes only works once all of what is asked has
 * gone past, from the top; jumping to its end does not count.
 * @param {number} id @param {any} card @param {any} [whole] What has to be seen. @param {any[]} [yes]
 */
function armed(id, card, whole, yes = []) {
  /** How far it was seen, as a part of its height. */
  let seen = whole ? 0 : 1
  let width = 0
  const row = card.querySelector('.row')
  const buttons = [...row.children]
  const where = () => {
    if (asks.inert || document.body.matches('.covered, .drawer') || document.querySelector('dialog')) return ''
    const { left, top, width } = row.getBoundingClientRect()
    return `${left} ${top} ${width}`
  }
  const rule = lib.steady(where)
  row.addEventListener('click', (/** @type {Event} */ event) => { if (!rule.counts(event.timeStamp)) event.stopPropagation() }, true)
  const more = button('', () => {
    // Opened from its top; after a jump, back to where the person was.
    const done = whole.classList.contains('all') ? seen * whole.scrollHeight : 0
    whole.classList.add('all')
    whole.scrollTop = 0
    asks.scrollTop += whole.getBoundingClientRect().top + done - asks.getBoundingClientRect().top - 40
    look()
  }, 'more')
  whole?.after(more)
  const look = () => {
    const still = rule.look()
    if (whole?.clientHeight && seen < 1) {
      // A phone was turned: the lines break elsewhere now, so from the top again.
      if (width !== whole.clientWidth) seen = 0
      width = whole.clientWidth
      const box = whole.getBoundingClientRect()
      const view = asks.getBoundingClientRect()
      const height = whole.scrollHeight
      const from = whole.scrollTop + Math.max(0, view.top - box.top)
      const to = whole.scrollTop + Math.min(box.bottom, view.bottom) - box.top
      if (from <= seen * height + 4 && to > seen * height) seen = to > height - 4 ? 1 : to / height
      const words = `Show all: ${Math.ceil((1 - seen) * height / parseFloat(getComputedStyle(whole).lineHeight))} more lines`
      if (more.textContent !== words) more.textContent = words
    }
    more.hidden = seen === 1
    for (const each of buttons) each.disabled = !still || replied.has(id) || (seen < 1 && yes.includes(each))
  }
  look()
  looks.set(card, look)
  return card
}
/** @param {Item} item @param {object} answer @param {any} card */
function reply(item, answer, card) {
  if (!here()) return notice('No connection. Try again when it is back.')
  replied.add(item.id)
  tell({ type: 'answer', conversation: current, item: item.id, ...answer })
  for (const each of card.querySelectorAll('button')) each.disabled = true
}
/** Which helper asks. @param {Item} item */
const asker = ({ helper }) => helper ? [make('p', { className: 'asker' }, `Helper: ${helper}`)] : []
/** @param {Item} item */
function permissionCard(item) {
  const whole = make('pre', { tabIndex: 0 }, item.detail)
  const card = make('section', { className: 'ask' }, ...asker(item), make('h2', {}, `May ${item.helper ? 'this helper' : 'Claude'} do this? ${item.title}`),
    ...(item.claudeSays ? [make('p', { className: 'soft' }, `Claude says: ${item.claudeSays}`)] : []), ...(item.detail ? [whole] : []))
  const say = (/** @type {string} */ choice) => () => reply(item, { choice }, card)
  const yes = [button('Yes', say('yes'), 'main'),
    ...(item.rule ? [make('button', { type: 'button', className: 'always', onclick: say('always') }, 'Yes, and do not ask again for now', make('code', {}, item.rule))] : [])]
  card.append(make('div', { className: 'row' }, /** @type {Node} */ (yes[0]), button('No', say('no')), ...yes.slice(1)))
  return armed(item.id, card, item.detail ? whole : undefined, yes)
}
/** @param {Item} item */
function questionCard(item) {
  const card = make('section', { className: 'ask' }, ...asker(item), ...item.questions.map(({ question, many, options }, i) => {
    const other = make('input', { type: 'text', className: 'other', placeholder: 'Something else', autocomplete: 'off' })
    other.setAttribute('aria-label', `Something else: ${question}`)
    const boxes = options.map(({ label, description }, n) => {
      const box = make('input', { type: many ? 'checkbox' : 'radio', name: `q${item.id}-${i}`, value: String(n) })
      if (!many) box.onchange = () => { other.value = '' }
      return make('label', {}, box, make('span', {}, label, ...(description ? [make('small', {}, description)] : [])))
    })
    if (!many) other.oninput = () => { for (const each of boxes) each.firstChild.checked = false }
    return make('fieldset', {}, make('legend', {}, question), ...boxes, other)
  }))
  card.append(make('div', { className: 'row' },
    button('Answer', () => {
      const answers = [...card.querySelectorAll('fieldset')].map((set) => ({
        picked: [...set.querySelectorAll(':checked')].map(({ value }) => Number(value)), other: set.querySelector('.other').value.trim(),
      }))
      if (answers.some(({ picked, other }) => !picked.length && !other)) return notice(answers.length > 1 ? 'Answer each question first.' : 'Choose an answer first.')
      byId('notice').hidden = true
      reply(item, { choice: 'yes', answers }, card)
    }, 'main'),
    button('Do not answer', () => reply(item, { choice: 'no' }, card))))
  return armed(item.id, card)
}

// --- the state ---

/** @type {Record<string, string>} */
const DOING = { starting: 'Claude is starting…', thinking: 'Claude is thinking…', writing: 'Claude is writing…', working: 'Claude is working…', compacting: 'Claude sums up the conversation, to make room…', retrying: 'Claude cannot be reached. It keeps trying…', stopping: 'Stopping…' }
/** Since when Claude does what it does now. */
let since = Date.now()
/** Not for what is over in a moment. */
const tick = () => { const lasts = Date.now() - since; byId('doing').querySelector('time').textContent = lasts < 3000 || state?.doing === 'idle' ? '' : reading.lasted(lasts) }
setInterval(tick, 1000)
function showState() {
  if (!state) return
  // Without a connection, what Claude does now is not known, so nothing says it.
  const known = here()
  document.body.classList.toggle('away', !known)
  const { doing, installed, signedIn } = state
  const works = (!state.conversation && !current && drafts.of('new').folder?.name) || state.folder
  const asking = [...shown.values()].some(isAsking)
  byId('status').textContent = works
  byId('doing').hidden = !known || (doing === 'idle' && !inCall()) || (asking && doing !== 'stopping')
  const { about, lasts } = state.waits
  byId('doing').querySelector('span').textContent = doing === 'idle' ? 'In a call. What you type now goes to Claude after it.' : doing === 'working' && about ? `Claude waits for: ${about}` : `${DOING[doing] ?? ''}${about ? ` (${about})` : ''}`
  since = Date.now() - lasts
  tick()
  byId('model').disabled = !loaded
  byId('panel').hidden = loaded && installed && signedIn !== false && shown.size > 0
  byId('panel').replaceChildren(...(!loaded ? [make('p', { className: 'soft', role: 'status' }, known ? 'Opening…' : 'Opens when the connection is back.')] : !installed ? [
    make('p', {}, 'Claude is not installed for the account that runs home base. On that machine, in a terminal of that account, run:'),
    make('pre', {}, 'curl -fsSL https://claude.ai/install.sh | bash'), button('Look again', () => tell({ type: 'look' }), 'main'),
  ] : signedIn === false ? [
    make('p', {}, make('strong', {}, 'Claude is not signed in.'), ' Do that in the terminal: Claude asks for it there, with your own Claude account. Then come back here.'),
    make('div', { className: 'row' }, openTerminal(), button('Look again', () => tell({ type: 'look' }))),
  ] : [
    make('h1', {}, 'What can Claude do for you?'),
    make('p', {}, `Claude works in ${works} `, button('Another folder', folder.ask)),
    teamChoice(),
    make('p', { className: 'soft' }, 'That is on your own machine. Whether it asks you first is shown at the top; press there to change it.'),
  ]))
  const away = state.conversation?.archived ? state.conversation : null
  byId('archived').hidden = !away
  byId('say').hidden = Boolean(away)
  if (away) byId('archived').replaceChildren(make('span', { className: 'soft' }, 'In the archive'), button('Restore', () => tell({ type: 'restore', conversation: away.id }), 'main'), button('Delete', () => groups.deleteDialog(away.id, away.title)))
  groups.show()
  model.show(state.model, state.conversation || current ? state.mode : drafts.of('new').mode ?? 'auto', Boolean(away) || !installed || signedIn === false)
  work.show(away || !known ? [] : state.work)
  pane.show({ conversation: state.conversation?.id ?? null, team: state.team && !away, worked: state.worked, known: known && loaded, work: away || !known ? [] : state.work })
  for (const each of document.querySelectorAll('.user.waiting > p')) if (each.textContent !== waits()) each.textContent = waits()
  settle()
  showDown()
  enable()
}
/** Only before the first message: Claude keeps the instructions it began with. */
function teamChoice() {
  const draft = drafts.of('new')
  const choice = (/** @type {boolean} */ team, /** @type {string} */ name, /** @type {string} */ about) => make('label', {},
    make('input', { type: 'radio', name: 'team', checked: Boolean(draft.team) === team, onchange: () => { draft.team = team; drafts.keep('new') } }), make('span', {}, name, make('small', {}, about)))
  return make('fieldset', { className: 'choices team-choice' }, make('legend', {}, 'Who does the work?'), choice(false, 'Claude alone', 'For a question, or work with a clear path.'),
    choice(true, 'With a team', 'Claude leads helpers with their own jobs, such as one that builds and one that looks for faults. For large or hard work. It uses much more of your subscription.'))
}
function enable() {
  const working = Boolean(state && state.doing !== 'idle')
  byId('call').disabled = !here() || !loaded || inCall() || dictate.busy()
  byId('microphone').hidden = inCall()
  text.placeholder = inCall() ? 'Goes to Claude after the call' : 'Message for Claude'
  byId('stop').hidden = !working
  byId('stop').disabled = !here() || !loaded || state?.doing === 'stopping'
  byId('send').disabled = !here() || drafts.of(place()).sent || attached.busy() || dictate.busy() || nothing()
  text.readOnly = drafts.of(place()).sent
}
/** On any device: the server says so. */
const inCall = () => state?.call === true
/** The conversation that a call begins, until the server has it. */
let begun = ''
byId('call').onclick = () => {
  if (!current && drafts.of('new').team) return notice('A call cannot begin a conversation with a team. Send a first message, and call then; or choose Claude alone.')
  if (!current) begun = newId()
  around({ call: current ?? begun, group: into ?? state?.group.id, folder: current ? undefined : drafts.of('new').folder?.path, mode: current ? undefined : drafts.of('new').mode, model: current ? undefined : drafts.of('new').model })
}
byId('stop').onclick = () => {
  const stop = () => tell({ type: 'stop', conversation: current })
  const helpers = state?.work.filter(({ kind, over }) => kind === 'helper' && !over).length ?? 0
  if (!helpers) return stop()
  const them = helpers === 1 ? 'its helper' : `its ${helpers} helpers`
  const box = groups.dialog(make('h1', {}, `Stop Claude and ${them}?`), make('p', { className: 'soft' }, `What they have done so far stays. To end just one helper, press End beside its name.${state?.work.some(({ kind }) => kind === 'command') ? ' A command that Claude itself started in the background goes on.' : ''}`),
    make('div', { className: 'row' }, button('Stop all', () => { box.close(); stop() }, 'main'), button('Cancel', () => box.close())))
}

// --- staying at the end, or where the person is reading ---

const scroll = /** @type {HTMLElement} */ (byId('scroll'))
/** Going along with what comes. One choice of the person, and not worked out again for each change. */
let following = true
/** What stands at the top of the view while not following, and where. @type {{ element: any, top: number } | null} */
let anchor = null
function toEnd() {
  following = true
  // Before the first message there is only what to choose, which begins at the top.
  scroll.scrollTop = current ? scroll.scrollHeight : 0
  showDown()
}
function settle() {
  if (following) return toEnd()
  if (anchor?.element.isConnected) scroll.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top
}
function remember() {
  const { top } = scroll.getBoundingClientRect()
  const element = [...byId('items').children].find((each) => each.getBoundingClientRect().bottom > top && !each.classList.contains('day'))
  anchor = element ? { element, top: element.getBoundingClientRect().top } : null
}
function showDown() {
  byId('down').hidden = following
}
/** Until when a move of the view is the person's own. Safari also moves it a little by itself while text is added. */
let handUntil = 0
for (const each of ['wheel', 'touchmove', 'pointerdown', 'keydown']) scroll.addEventListener(each, () => { handUntil = Date.now() + (each === 'touchmove' ? 1500 : 500) }, { passive: true })
let lastTop = 0
scroll.addEventListener('scroll', () => {
  const { scrollTop, scrollHeight, clientHeight } = scroll
  if (scrollHeight - scrollTop - clientHeight < 12) following = true
  else if (scrollTop < lastTop && Date.now() < handUntil) following = false
  lastTop = scrollTop
  if (!following) remember()
  showDown()
  reachBack()
}, { passive: true })
// Every change of height counts: also the phone's keyboard, or a part that is opened.
const sizes = new ResizeObserver(settle)
sizes.observe(scroll)
sizes.observe(byId('column'))
byId('down').onclick = toEnd
/** Asked for what came before, and not here yet. */
let asked = false
function askEarlier() {
  if (asked || !here() || !loaded) return
  asked = true
  tell({ type: 'earlier', conversation: current, before: Math.min(...[...shown.values()].map(({ item }) => item.place)) })
}
byId('earlier').onclick = askEarlier
/** Comes by itself for who scrolls up, before they are at the top. */
function reachBack() {
  if (!following && !byId('earlier').hidden && scroll.scrollTop < 2 * scroll.clientHeight) askEarlier()
}

// --- typing ---

const text = /** @type {HTMLTextAreaElement} */ (byId('text'))
const MAX_TEXT = 100_000
const drafts = lib.chatDrafts({ newId, most: MAX_TEXT, store: (/** @type {string} */ key, /** @type {object | null} */ draft) => around({ draft, key }) })
/** The page around us gave what was kept. */
let kept = false
/** Under what the box is kept. */
const place = () => current === undefined ? '' : current ?? 'new'
/** The box shows what belongs here, and never anything else. */
function showDraft() {
  const draft = drafts.of(place())
  if (text.value !== draft.text) text.value = draft.text
  attached.set(draft.files, place())
  grow()
}
/** What is attached, in a row above the box. */
const attached = lib.chatFiles(byId('files'), (/** @type {string} */ key = place()) => {
  // One can arrive while another conversation is open, or after its own was deleted.
  if (key !== place() && !drafts.some(key)) return
  drafts.of(key).files = attached.attached(key)
  drafts.keep(key)
  enable()
})
const dictate = lib.chatDictate({
  make, button, around, place, changed: () => enable(), cursor: () => text.selectionEnd,
  land(/** @type {string} */ key, /** @type {string} */ words, /** @type {number} */ at) {
    // Its conversation was deleted meanwhile: better here than nowhere.
    if (key !== place() && key !== 'new' && !drafts.some(key) && !groups.has(key)) return putBack(place(), words)
    const end = drafts.insert(key, words, at)
    if (key !== place()) return
    showDraft()
    if (!touch) text.focus()
    text.setSelectionRange(end, end)
  },
})
/** In the box, for the person to send. @param {string} words */
function write(words) {
  const end = drafts.insert(place(), words, text.selectionEnd)
  showDraft()
  text.focus()
  text.setSelectionRange(end, end)
}
// On a slow line somebody can type before this script is here.
drafts.of('').text = text.value
const nothing = () => !text.value.trim() && !attached.attached().length
function grow() {
  text.style.height = 'auto'
  text.style.height = `${text.scrollHeight + 2}px`
  enable()
}
text.oninput = () => {
  drafts.of(place()).text = text.value
  drafts.keep(place())
  grow()
}
/** @param {string} key @param {string} words @param {import('./files.js').ChatFile[]} [files] */
function putBack(key, words, files = []) {
  drafts.give(key, words, files)
  if (key !== place()) return
  showDraft()
  text.focus()
}
/** The one deleted here, of which nothing needs to be told. */
let deleted = ''
/** What was typed in a conversation that is not there goes back to "New conversation". @param {string} key */
function anew(key) {
  const here = key === place()
  drafts.move(key, 'new')
  attached.move(key, 'new')
  dictate.moved(key, 'new')
  if (here) go(null)
}
/** @param {{ conversation?: string, id?: string, unknown?: boolean, sure?: boolean, item?: number, why: string, go?: string }} message */
function refused({ conversation: key = '', id = '', unknown, sure, item = 0, why, go }) {
  // An answer to a question: its buttons work again.
  if (item) { replied.delete(item); return notice(why) }
  if (sure) doubted = drafts.of(key).text
  const here = !key || key === place()
  // It never began or was deleted, so there is no tab for it.
  if (drafts.refused(key, id) && unknown) anew(key)
  if (here) showDraft()
  notice(here ? why : `What you wrote in another conversation was not sent: ${why}`, go)
}
/** For the few things that the chat cannot do. */
const openTerminal = (className = 'main') => button('Open the terminal', () => around({ go: 'terminal' }), className)
/** @param {string} words @param {string} [go] Where the person can do something about it. */
function notice(words, go) {
  byId('notice').replaceChildren(words, ...(go === 'terminal' ? [openTerminal()] : []))
  byId('notice').hidden = false
}
/** What the server took for a key. Sent again as it is, the person is sure. */
let doubted = ''
/** again: the page sends it by itself, after a lost connection. @param {string} key */
function say(key, again = false) {
  const { id, text, files, group, folder, mode, model: chosen, team } = drafts.of(key)
  tell({ type: 'say', ...(again && { again }), conversation: key, id, text, group, ...(text && text === doubted && { sure: true }), ...(folder && { folder: folder.path }), ...(mode && { mode }), ...(chosen && { model: chosen }), ...(team && { team }), ...(files.length && { files: files.map((/** @type {import('./files.js').ChatFile} */ { id }) => id) }) })
}
function sendIt() {
  if (drafts.of(place()).sent || nothing() || attached.busy() || dictate.busy() || !here()) return
  if (text.value.length > MAX_TEXT) return notice(`This is too long to send: ${text.value.length.toLocaleString()} characters, and ${MAX_TEXT.toLocaleString()} is the most.`)
  byId('notice').hidden = true
  if (current) drafts.send(current)
  else {
    // From here on it has a name of its own, and "New conversation" is another one.
    current = drafts.send(place(), into)
    attached.move('new', current)
    setLoaded(true)
  }
  showDraft()
  say(place())
  groups.show()
  enable()
  toEnd()
}
byId('send').onclick = sendIt
// Keeps the phone's keyboard open.
byId('send').onpointerdown = byId('send').onmousedown = (/** @type {Event} */ event) => event.preventDefault()
text.onkeydown = (event) => {
  if (event.key === 'Escape' && !text.value && !event.isComposing) return byId('stop').click()
  // On a phone, Enter makes a new line.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || touch) return
  event.preventDefault()
  sendIt()
}
text.onfocus = () => around({ typing: true })
text.onblur = () => around({ typing: false })

// --- conversations ---

function jump() {
  const element = found && shown.get(found.item)?.element
  if (!found || !element?.isConnected) return void (found = null)
  // The words themselves: an answer can be longer than the page.
  const range = lib.chatFind(element, found.words)
  following = false
  const at = (range ?? element).getBoundingClientRect().top
  scroll.scrollTop += at - scroll.getBoundingClientRect().top - scroll.clientHeight / 3
  element.classList.add('found')
  setTimeout(() => element.classList.remove('found'), 2500)
  remember()
  showDown()
  found = null
}
/** @type {any} */
let slow
/** Until it is here, nothing on the page can be pressed: it is of where we were. @param {boolean} now */
function setLoaded(now) {
  clearTimeout(slow)
  loaded = now
  scroll.inert = asks.inert = !now
  // Only when it takes long, or each change would blink.
  if (!now) slow = setTimeout(() => { layOut(); showState() }, 200)
}
/** again: the page asks by itself, not because the person went there. */
function askFor(again = false) {
  tell({ type: 'open', ...(again && { again, typed: drafts.typed() }), ...(current !== undefined && { conversation: current, since: newest }), ...(current === null && into && { group: into }), ...(found && { at: found.item }) })
  // The server knows this only of a connection, and the page shows what it says.
  const { model: chosen } = drafts.of('new')
  if (!current && chosen) tell({ type: 'choose', again: true, conversation: null, ...chosen })
}
/** To another conversation. The box goes along at once; the rest when the server gives it, which can be after the connection is back. @param {string | null} id @param {string | null} [group] @param {{ item: number, words: string } | null} [at] */
function go(id, group, at = null) {
  dictate.leave(id ?? 'new')
  current = id
  // Null: the one that is being made now, whose id we do not know yet.
  into = group === null || id ? undefined : group ?? state?.group.id
  found = at
  newest = 0
  shown.clear()
  cards.close()
  following = true
  if (state) state = { ...state, conversation: null, doing: 'idle', call: false, afterCall: false, mode: '', work: [], team: false, worked: false }
  setLoaded(false)
  byId('earlier').hidden = true
  byId('archived').hidden = true
  byId('say').hidden = false
  showDraft()
  groups.show()
  askFor()
}
/** @param {string | null} id @param {string | null} [group] @param {{ item: number, words: string } | null} [at] */
function open(id, group, at) {
  byId('notice').hidden = true
  go(id, group, at)
  if (id === null && !touch) text.focus()
}
const groups = lib.chatGroups({ make, button, openTerminal, open, inOrder, keep: (/** @type {boolean} */ showAway) => around({ showAway }), tell: (/** @type {any} */ message) => {
  if (!here()) return notice('No connection. Try again when it is back.')
  tell(message)
  if (message.type === 'delete') deleted = message.conversation
}, shows: () => ({ id: current ?? null, group: state?.group.id ?? '', begins: current === null || (loaded && !state?.conversation) }) })
const work = lib.chatWork({ make, button, dialog: groups.dialog, end: (/** @type {string} */ id) => here() ? tell({ type: 'end-work', conversation: current, work: id }) : notice('No connection. Try again when it is back.') })
const pane = lib.chatPane({
  make, button, notice, inOrder, dialog: groups.dialog, tell, whole: attached.whole, end: work.sure, lasted: reading.lasted,
  asks: () => [...shown.values()].filter(isAsking).sort((a, b) => a.item.place - b.item.place).map(({ item }) => ({ helper: item.helper, words: item.questions[0]?.question ?? item.title })),
  answer: () => asks.scrollIntoView({ block: 'nearest' }),
  free: () => !inCall() && !dictate.busy() && !document.querySelector('dialog') && ![...shown.values()].some(isAsking) && !String(getSelection()),
})
const cards = lib.chatCards({
  make, button, notice, here, tell, dialog: groups.dialog,
  open: (/** @type {string} */ url, /** @type {string} */ server) => around({ open: url, of: server }),
  write: (/** @type {string} */ words) => putBack(place(), words),
})
const model = lib.chatModel({ asks: (/** @type {string} */ mode) => {
  if (!current) {
    drafts.of('new').mode = mode
    drafts.keep('new')
    return showState()
  }
  if (!here()) return notice('No connection. Try again when it is back.')
  tell({ type: 'mode', conversation: current, mode })
}, make, button, dialog: groups.dialog, shows: () => current ?? null, tell(/** @type {any} */ message) {
  if (!here()) return notice('No connection. Try again when it is back.')
  if (message.type === 'choose' && !current) {
    drafts.of('new').model = { model: message.model, effort: message.effort }
    drafts.keep('new')
  }
  tell(message)
} })
const folder = lib.chatFolder({ make, button, dialog: groups.dialog, tell: (/** @type {object} */ message) => here() ? tell(message) : notice('No connection. Try again when it is back.'), chosen(/** @type {import('./folder.js').Folder} */ one) {
  drafts.of('new').folder = one
  drafts.keep('new')
  showState()
} })
/** The answer that is new was looked at. */
function seen() {
  if (document.visibilityState === 'visible' && loaded && current && groups.news(current)) tell({ type: 'read', conversation: current })
}
document.addEventListener('visibilitychange', seen)
