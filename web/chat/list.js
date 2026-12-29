/**
 * The groups, in a column beside the chat, or over it where there is no room: those with open
 * conversations, those without, and those put away. A group is named and put away here, and what
 * was deleted comes back from here. The server says what there is.
 */

/** @typedef {import('./groups.js').Tab} Tab */
/** @typedef {import('./groups.js').Group} Group */
/** @typedef {{ id: string, name: string, group: boolean, conversations: number, at: number, until: number }} Thrown */
/** @typedef {{ make: any, button: any, dialog: any, mark: (mark: Tab['mark']) => any, inOrder: (box: any, rows: any[]) => void, tell: (message: object) => void, open: (id: string | null, group?: string | null, at?: { item: number, words: string }) => void, shows: () => { id: string | null, group: string }, keep: (away: boolean) => void }} AroundList */
Object.assign(window, { chatList: (/** @type {AroundList} */ { make, button, dialog, mark, inOrder, tell, open, shows, keep }) => {
  const byId = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id))
  const { guarded } = /** @type {any} */ (window)
  const list = byId('list'), opener = byId('chats'), scrim = byId('scrim'), search = byId('find'), title = byId('title')
  const rows = list.querySelector('.rows'), hits = list.querySelector('.hits')
  const wide = matchMedia('(min-width: 64rem)')
  const touch = matchMedia('(pointer: coarse)').matches
  /** @type {Group[]} */
  let groups = []

  // --- over the chat, on a small screen ---

  /** @param {boolean} is */
  function slide(is) {
    is &&= !wide.matches
    document.body.classList.toggle('drawer', is)
    scrim.hidden = !is
    opener.setAttribute('aria-expanded', String(is))
    list.inert = !is && !wide.matches
    if (is) list.querySelector('[aria-current]')?.focus({ preventScroll: true })
    else order = null
    draw()
  }
  opener.onclick = () => slide(!document.body.classList.contains('drawer'))
  scrim.onclick = byId('list-close').onclick = () => { slide(false); opener.focus() }
  wide.onchange = () => slide(false)
  list.addEventListener('keydown', (/** @type {KeyboardEvent} */ { key }) => { if (key === 'Escape' && !naming && document.body.classList.contains('drawer')) { slide(false); opener.focus() } })
  /** @param {string | null} id @param {string | null} [group] @param {{ item: number, words: string }} [at] */
  const go = (id, group, at) => { slide(false); open(id, group, at) }

  // --- names, in their own place ---

  /** The group whose name is being changed, and where. @type {{ id: string, at: any } | null} */
  let naming = null
  /** Made just now, so its name is asked for. */
  let making = false
  /** @param {Group} group @param {any} at The element that shows the name. */
  function rename(group, at) {
    if (naming) return
    const box = make('input', { type: 'text', className: 'name', value: group.name, maxLength: 100, autocomplete: 'off' })
    box.setAttribute('aria-label', 'Name of this group')
    naming = { id: group.id, at }
    const done = (/** @type {boolean} */ save) => {
      if (!naming) return
      naming = null
      const name = box.value.trim()
      box.replaceWith(at)
      if (save && name && name !== group.name) tell({ type: 'rename-group', group: group.id, name })
      draw()
    }
    box.onkeydown = (/** @type {KeyboardEvent} */ event) => {
      if (event.isComposing) return
      if (event.key === 'Enter') done(true)
      if (event.key === 'Escape') { event.stopPropagation(); done(false) }
    }
    box.onblur = () => done(true)
    at.replaceWith(box)
    box.focus()
    box.select()
  }
  title.onclick = () => { const group = groups.find(({ id }) => id === shows().group); if (group) rename(group, title) }
  byId('new-group').onclick = () => {
    making = true
    tell({ type: 'new-group', name: 'New group' })
    go(null, null)
  }

  // --- what can be done with a group ---

  /** @param {Group} group @param {boolean} away */
  const putAway = (group, away) => {
    order = null
    tell({ type: 'away-group', group: group.id, away })
    if (away) leave(group)
  }
  /** Not left standing in what was just cleared away. @param {Group} group */
  function leave(group) {
    if (shows().group !== group.id) return
    const next = groups.filter((one) => one.id !== group.id && !one.away).sort((a, b) => lastOf(b) - lastOf(a))[0]
    if (next) enter(next)
    else go(null, null)
  }
  /** @param {Group} group */
  function throwAway(group) {
    const n = group.conversations.length + group.closed
    const works = group.conversations.some(({ mark }) => mark === 'busy' || mark === 'asks')
    const box = dialog(make('h1', {}, `Delete “${group.name}”${n ? ` and the ${n === 1 ? 'chat' : `${n} chats`} in it` : ''}?`),
      ...(works ? [make('p', {}, 'Claude is still at work in it. That stops.')] : []),
      make('p', { className: 'soft' }, 'You can restore it for 30 days, from Recently deleted at the bottom of this list.'),
      make('div', { className: 'row' }, button('Delete', () => { box.close(); order = null; leave(group); tell({ type: 'delete-group', group: group.id }); if (trash) tell({ type: 'thrown' }) }, 'main'), button('Cancel', () => box.close())))
  }
  /** Without a mouse there is nothing to hover over. @param {Group} group @param {any} at */
  function menu(group, at) {
    const act = (/** @type {string} */ label, /** @type {() => void} */ work) => button(label, () => { box.close(); work() })
    const box = dialog(make('h1', {}, group.name), ...(count(group).length ? [make('p', { className: 'tally' }, ...inWords(group))] : []), make('div', { className: 'menu' }, act('Rename', () => rename(group, at)),
      act(group.away ? 'Take back out' : 'Put away', () => putAway(group, !group.away)), act('Delete', () => throwAway(group))), button('Close', () => box.close()))
  }
  /** To what was used last in it, or to a new one. @param {Group} group */
  function enter(group) {
    const last = [...group.conversations].sort((a, b) => b.at - a.at)[0]
    go(last?.id ?? null, group.id)
  }

  // --- the rows ---

  const lastOf = (/** @type {Group} */ { conversations }) => Math.max(0, ...conversations.map(({ at }) => at))
  /** @param {number} at */
  const ago = (at) => {
    const minutes = Math.floor((Date.now() - at) / 60_000)
    return minutes < 1 ? 'just now' : `${minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : minutes < 7 * 1440 ? `${Math.floor(minutes / 1440)}d` : `${Math.floor(minutes / 10080)}w`} ago`
  }
  /** What is most pressing goes first. */
  const MARKS = /** @type {const} */ ([['failed', 'gone wrong'], ['asks', 'waiting for you'], ['busy', 'at work'], ['news', 'with a new answer']])
  const count = (/** @type {Group} */ { conversations }) => MARKS.map(([kind, words]) => ({ kind, words, n: conversations.filter((one) => one.mark === kind).length })).filter(({ n }) => n)
  /** The numbers of a group, written out. @param {Group} group */
  const inWords = (group) => {
    const parts = count(group)
    const rest = group.conversations.length - parts.reduce((sum, { n }) => sum + n, 0)
    return [...parts.map(({ kind, words, n }) => make('span', { className: kind }, `${n} ${words}`)), ...(rest ? [`${rest} at rest`] : [])].flatMap((one, i) => i ? [' · ', one] : [one])
  }
  /** What a person has to know of, whatever is hidden. Not so a new answer in what they put away. @param {Group} group */
  const calls = (group) => count(group).find(({ kind }) => kind === 'asks' || kind === 'failed' || kind === 'news' && !group.away)?.kind
  const HEADS = { active: 'Active', inactive: 'Inactive', away: 'Put away' }
  /** @param {Group} group @returns {keyof typeof HEADS} */
  const partOf = (group) => group.away ? 'away' : group.conversations.length ? 'active' : 'inactive'
  /** The order that is shown. It stays while a finger or a mouse is on the list, so that nothing moves under it. @type {string[] | null} */
  let order = null
  const held = () => document.body.classList.contains('drawer') || list.matches(':hover')
  list.addEventListener('pointerleave', () => { if (order && !document.body.classList.contains('drawer')) { order = null; draw() } })

  /** Each group keeps its element. @type {Map<string, { row: any, group: Group, drawn: string }>} */
  const known = new Map()
  /** The group whose numbers are written out. */
  let told = ''
  /** @param {Group} group */
  function rowOf(group) {
    const one = known.get(group.id) ?? { row: make('div', { className: 'group' }), group, drawn: '' }
    known.set(group.id, one)
    one.group = group
    const here = group.id === shows().group
    const parts = count(group)
    const part = partOf(group)
    const when = part === 'inactive' || !group.conversations.length ? '' : ago(lastOf(group))
    const now = JSON.stringify([group.name, group.away, here, parts, group.conversations.length, when, told === group.id])
    if (one.drawn === now || naming?.id === group.id && one.row.contains(document.activeElement)) return one.row
    one.drawn = now
    const { row } = one
    row.className = `group ${part}${here ? ' here' : ''}`
    const name = make('span', { className: 'title' }, group.name)
    const n = group.conversations.length
    const press = make('button', { type: 'button', className: 'enter', onclick: (/** @type {MouseEvent} */ { detail }) => { if (detail < 2) enter(one.group) } },
      make('span', { className: 'at' }, parts[0] ? mark(parts[0].kind) : part === 'inactive' ? make('i', { className: 'mark rests' }) : ''),
      make('span', { className: 'words' }, name, ...(when ? [make('small', {}, `${when} · `)] : [])))
    if (here) press.setAttribute('aria-current', 'true')
    // With a mouse the name itself; the menu has it too.
    row.ondblclick = (/** @type {any} */ { target }) => { if (!touch && target.closest('.enter')) rename(one.group, row.querySelector('.enter')) }
    press.oncontextmenu = (/** @type {Event} */ event) => { event.preventDefault(); menu(one.group, row.querySelector('.enter')) }
    if (when) {
      const line = `${n} chat${n === 1 ? '' : 's'}`
      const all = parts.length === 1 && parts[0]?.n === n
      const numbers = make('span', { className: `tally ${all ? parts[0]?.kind : ''}` }, line,
        ...(parts.length && !all ? [' (', ...parts.flatMap(({ kind, n }, i) => [...(i ? ['/'] : []), make('span', { className: kind }, String(n))]), ')'] : []))
      press.querySelector('small').append(numbers)
      // Not on a touch screen: they are in the middle of the row, where a finger that wants to go there lands. The menu has them.
      if (parts.length && !touch) numbers.onclick = (/** @type {Event} */ event) => { event.stopPropagation(); told = told === group.id ? '' : group.id; draw() }
      numbers.onpointerenter = (/** @type {PointerEvent} */ { pointerType }) => { if (pointerType === 'mouse' && parts.length) { told = group.id; draw() } }
      numbers.onpointerleave = (/** @type {PointerEvent} */ { pointerType }) => { if (pointerType === 'mouse' && told) { told = ''; draw() } }
    }
    const tool = (/** @type {string} */ label, /** @type {string} */ path, /** @type {() => void} */ work, kind = '') => {
      const made = make('button', { type: 'button', className: `tool-button ${kind}`, title: label, onclick: work })
      made.setAttribute('aria-label', `${label}: ${group.name}`)
      made.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`
      return made
    }
    const tools = touch ? here ? [tool('More', 'M5 12h.01M12 12h.01M19 12h.01', () => menu(one.group, row.querySelector('.enter')))] : []
      : [tool(group.away ? 'Take back out' : 'Put away', group.away ? 'M12 20V10M7.5 14L12 9.5l4.5 4.5M4 5h16' : 'M4 5h16v4H4zM5.5 9v10h13V9M10 13h4', () => putAway(one.group, !one.group.away), 'aside'),
        tool('Delete', 'M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.5 10.5v5.5M13.5 10.5v5.5', () => throwAway(one.group), 'bin')]
    row.replaceChildren(press, ...(tools.length ? [make('div', { className: 'tools-here' }, ...tools)] : []),
      ...(told === group.id ? [make('div', { className: 'told', role: 'tooltip' }, ...inWords(group))] : []))
    return row
  }
  const heads = new Map(Object.entries(HEADS).map(([part, words]) => [part, make('p', { className: 'head' }, words, ' ', make('span'))]))
  const showAway = byId('show-away')
  showAway.onchange = () => { keep(showAway.checked); order = null; draw() }
  function draw() {
    if (!order || !held()) order = [...groups].sort((a, b) => lastOf(b) - lastOf(a)).map(({ id }) => id)
    const place = (/** @type {Group} */ { id }) => { const at = order?.indexOf(id) ?? -1; return at < 0 ? -1 : at }
    const sorted = [...groups].sort((a, b) => place(a) - place(b))
    for (const id of known.keys()) if (!groups.some((one) => one.id === id)) known.delete(id)
    inOrder(rows, /** @type {(keyof typeof HEADS)[]} */ (['active', 'inactive', 'away']).flatMap((part) => {
      // The one the person is in is always there to be seen, and one that needs them.
      const all = sorted.filter((group) => partOf(group) === part && (part !== 'away' || showAway.checked || group.id === shows().group || calls(group)))
      const head = heads.get(part)
      head.lastChild.textContent = String(all.length)
      return all.length ? [head, ...all.map(rowOf)] : []
    }))
    const here = groups.find(({ id }) => id === shows().group)
    if (here && naming?.at !== title) title.textContent = here.name
    if (making && here && !here.conversations.length && here.name === 'New group') {
      making = false
      // Where it can be seen: a column that is not there has no place for it.
      rename(here, wide.matches ? known.get(here.id)?.row.querySelector('.enter') ?? title : title)
    }
    // What waits in other groups, for who does not see the list.
    const others = groups.filter(({ id }) => id !== shows().group).map(calls)
    const most = MARKS.find(([kind]) => others.includes(kind))?.[0]
    opener.querySelector('.mark')?.remove()
    if (most) opener.append(mark(most))
  }
  setInterval(draw, 30_000)

  // --- searching ---

  let searches = 0
  /** @type {any} */
  let soon
  const alsoAway = byId('find-away')
  const words = () => search.value.trim()
  function look() {
    clearTimeout(soon)
    hits.hidden = !words()
    rows.hidden = Boolean(words())
    alsoAway.parentElement.hidden = !words()
    if (!words()) return
    const plain = words().toLowerCase()
    const named = groups.filter(({ name, away }) => name.toLowerCase().includes(plain) && (alsoAway.checked || !away))
    hits.replaceChildren(...band('Groups', named.map((group) => found(group.name, group.away ? 'put away' : '', [], () => enter(group)))))
    soon = setTimeout(() => tell({ type: 'search', id: ++searches, text: words(), away: alsoAway.checked }), 200)
  }
  search.oninput = alsoAway.onchange = look
  search.onkeydown = (/** @type {KeyboardEvent} */ event) => { if (event.key === 'Escape' && search.value) { event.stopPropagation(); search.value = ''; look() } }
  /** @param {string} title @param {any[]} all */
  const band = (title, all) => all.length ? [make('p', { className: 'head' }, title, ' ', make('span', {}, String(all.length))), ...all] : []
  /** @param {string} title @param {string} where @param {(Node | string)[]} text @param {() => void} press */
  const found = (title, where, text, press) => make('button', { type: 'button', className: 'hit', onclick: press }, make('span', { className: 'title' }, title), ...(text.length ? [make('span', { className: 'text' }, ...text)] : []), ...(where ? [make('small', {}, where)] : []))
  /** Without most of the signs that only give a text its form. @param {string} text */
  const bare = (text) => text.replace(/<\/?[a-z][^<>]*>|[*`#|]+/gi, '')

  // --- recently deleted ---

  let trash = false
  const trashList = byId('thrown-list')
  byId('thrown').onclick = () => {
    trash = !trash
    byId('thrown').setAttribute('aria-expanded', String(trash))
    trashList.hidden = !trash
    if (trash) tell({ type: 'thrown' })
  }
  /** @param {Thrown} one */
  function thrownRow(one) {
    const days = Math.max(0, Math.ceil((one.until - Date.now()) / 86_400_000))
    const back = button('Restore', () => { order = null; tell({ type: 'bring-back', conversation: one.id }); if (!one.group) go(one.id) })
    const forget = button('Delete forever', () => {
      const box = dialog(make('h1', {}, `Delete “${one.name}” forever?`), make('p', {}, `It is removed from home base for good${one.conversations ? `, with the ${one.conversations === 1 ? 'chat' : `${one.conversations} chats`} in it` : ''}. Claude keeps a copy of its own on this machine, which stays.`),
        // It can come up right under the finger that pressed the button of the same name.
        make('div', { className: 'row' }, guarded(button('Delete forever', () => { box.close(); tell({ type: 'forget', conversation: one.id }) }, 'main')), button('Cancel', () => box.close())))
    }, 'bad')
    return make('div', { className: 'thrown' }, make('span', { className: 'title' }, one.name),
      make('small', {}, `Deleted ${new Date(one.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${days} day${days === 1 ? '' : 's'} left${one.group ? ` · ${one.conversations} chat${one.conversations === 1 ? '' : 's'}` : ''}`),
      make('div', { className: 'both' }, back, forget))
  }

  slide(false)
  return {
    /** @param {Group[]} now */
    show(now) { groups = now; draw() },
    /** @param {boolean} away */
    begin(away) { showAway.checked = away; draw() },
    /** @param {Thrown[]} all */
    thrown(all) {
      trashList.replaceChildren(make('p', {}, 'Deleted groups and chats are kept for 30 days, then removed for good.'), ...all.map(thrownRow), ...(all.length ? [] : [make('p', {}, 'Nothing here.')]))
    },
    /** @param {{ id: number, hits: { conversation: string, title: string, group: string, archived: boolean, item: number | null, before: string, match: string, after: string }[], more: boolean }} answer */
    found({ id, hits: all, more }) {
      if (id !== searches || !words()) return
      const said = words()
      const where = (/** @type {{ group: string, archived: boolean }} */ { group, archived }) => [groups.find((one) => one.id === group)?.name ?? '', ...(archived ? ['closed'] : [])].filter(Boolean).join(' · ')
      const plain = said.toLowerCase()
      const named = groups.filter(({ name, away }) => name.toLowerCase().includes(plain) && (alsoAway.checked || !away))
      hits.replaceChildren(...band('Groups', named.map((group) => found(group.name, group.away ? 'put away' : '', [], () => enter(group)))),
        ...band('Chats', all.filter(({ item }) => item === null).map((hit) => found(hit.title, where(hit), [], () => go(hit.conversation)))),
        ...band('In conversations', all.filter(({ item }) => item !== null).map((hit) => found(hit.title, where(hit), [bare(hit.before), make('mark', {}, hit.match), bare(hit.after)], () => go(hit.conversation, undefined, { item: Number(hit.item), words: said })))),
        ...(all.length || named.length ? [] : [make('p', { className: 'none' }, 'Nothing found.')]),
        ...(more ? [make('p', { className: 'none' }, 'There is more. Another word makes the list shorter.')] : []))
    },
  }
} })
