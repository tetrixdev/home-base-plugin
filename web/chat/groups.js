/**
 * The conversations: groups of them, each with its tabs, the list of all, and the archive. The
 * server says what there is and what goes on in each; this only shows it and passes on what is chosen.
 */

/** @typedef {{ id: string, title: string, planned?: boolean, mark: '' | 'asks' | 'busy' | 'failed' | 'news' }} Tab */
/** @typedef {{ id: string, name: string, conversations: Tab[] }} Group */
/** @typedef {{ make: any, button: any, tell: (message: object) => void, open: (id: string | null, group?: string | null, at?: { item: number, words: string }) => void, shows: () => { id: string | null, group: string, begins: boolean } }} Around */
Object.assign(window, { chatGroups: (/** @type {Around} */ { make, button, tell, open, shows }) => {
  /** @type {Group[]} */
  let groups = []
  const strip = /** @type {HTMLElement} */ (document.getElementById('tabs'))
  const WORDS = { asks: 'Waits for you', busy: 'Claude is at work', failed: 'Something went wrong', news: 'New answer', '': '' }
  /** @param {Tab['mark']} mark */
  const dot = (mark) => {
    const element = make('i', { className: `mark ${mark}`, title: WORDS[mark], role: 'img' }, mark === 'asks' ? '?' : mark === 'failed' ? '!' : '')
    element.setAttribute('aria-label', WORDS[mark])
    return element
  }
  const find = (/** @type {string | null} */ id) => groups.flatMap(({ conversations }) => conversations).find((one) => one.id === id)

  /** @param {...(Node | string)} children */
  function dialog(...children) {
    document.querySelector('dialog')?.remove()
    const box = make('dialog', {}, ...children)
    box.onclose = () => box.remove()
    document.body.append(box)
    box.showModal()
    return box
  }
  /** @param {string} title @param {string} value @param {string} hint @param {(name: string) => void} save */
  function nameDialog(title, value, hint, save) {
    const name = make('input', { type: 'text', value, maxLength: 100, autocomplete: 'off' })
    name.setAttribute('aria-label', 'Name')
    // Not a form: the frame is not allowed to send one.
    const done = () => { box.close(); save(name.value) }
    name.onkeydown = (/** @type {KeyboardEvent} */ event) => { if (event.key === 'Enter' && !event.isComposing) done() }
    const box = dialog(make('h1', {}, title), name, ...(hint ? [make('p', { className: 'soft' }, hint)] : []),
      make('div', { className: 'row' }, button('Save', done, 'main'), button('Cancel', () => box.close())))
    name.select()
  }
  /** @param {Tab} tab */
  function tabMenu({ id, title, mark, planned }) {
    const group = groups.find(({ conversations }) => conversations.some((one) => one.id === id))
    const others = groups.filter((one) => one !== group)
    const tabs = group?.conversations ?? []
    const i = tabs.findIndex((one) => one.id === id)
    const box = dialog(make('h1', {}, title), make('div', { className: 'menu' },
      button('Rename', () => nameDialog('Name of this conversation', title, 'Empty: the first words you said in it.', (name) => tell({ type: 'rename', conversation: id, name }))),
      ...(i > 0 ? [button('Move to the left', () => { box.close(); place(id, tabs[i - 1]?.id) })] : []),
      ...(i < tabs.length - 1 ? [button('Move to the right', () => { box.close(); place(id, tabs[i + 2]?.id) })] : []),
      ...(others.length ? [button('Move to another group', () => {
        const choice = dialog(make('h1', {}, 'Move to'), make('div', { className: 'menu' }, ...others.map((one) => button(one.name, () => { choice.close(); tell({ type: 'move', conversation: id, group: one.id }) }))),
          button('Cancel', () => choice.close()))
      })] : []),
      button('Archive', () => {
        const works = mark === 'busy' || mark === 'asks'
        if (works || planned) {
          const sure = dialog(make('h1', {}, works ? 'Claude is still at work here' : 'Claude has something planned here'), make('p', {}, works ? 'If you archive this conversation, it stops.' : 'If you archive this conversation, its timer will not come.'),
            make('div', { className: 'row' }, button('Stop and archive', () => { sure.close(); archive(id) }, 'main'), button('Cancel', () => sure.close())))
        } else { box.close(); archive(id) }
      })), button('Close', () => box.close()))
  }
  /** Before another tab, or at the end. @param {string} id @param {string} [before] */
  const place = (id, before) => tell({ type: 'place', conversation: id, before })
  /** To its neighbour, if it was open. @param {string} id */
  function archive(id) {
    tell({ type: 'archive', conversation: id })
    if (shows().id !== id) return
    const all = groups.find(({ conversations }) => conversations.some((one) => one.id === id))?.conversations ?? []
    const i = all.findIndex((one) => one.id === id)
    open((all[i + 1] ?? all[i - 1])?.id ?? null, shows().group)
  }

  /** The tab that is being dragged. */
  let dragged = ''
  function drawStrip() {
    const { id: current, group: groupId } = shows()
    const tabs = groups.find(({ id }) => id === groupId)?.conversations ?? []
    const before = strip.scrollLeft
    const was = strip.dataset.current
    strip.replaceChildren(...tabs.map((tab) => {
      const here = tab.id === current
      const each = make('button', { type: 'button', className: 'tab', title: tab.title, onclick: (/** @type {MouseEvent} */ { detail }) => { if (!here) open(tab.id); else if (detail < 2) tabMenu(tab) }, oncontextmenu: (/** @type {Event} */ event) => { event.preventDefault(); tabMenu(tab) } },
        ...(tab.mark ? [dot(tab.mark)] : []), make('span', {}, tab.title), ...(here ? [make('b', { ariaHidden: 'true' }, '⋯')] : []))
      each.draggable = true
      each.ondragstart = (/** @type {any} */ { dataTransfer }) => { dragged = tab.id; dataTransfer.effectAllowed = 'move'; dataTransfer.setData('text/plain', tab.title) }
      each.ondragover = (/** @type {Event} */ event) => { if (dragged && dragged !== tab.id) event.preventDefault() }
      each.ondrop = (/** @type {any} */ event) => {
        event.preventDefault()
        if (!dragged || dragged === tab.id) return
        const { left, width } = each.getBoundingClientRect()
        // On its right half: after it.
        const before = event.clientX > left + width / 2 ? tabs[tabs.indexOf(tab) + 1]?.id : tab.id
        if (before !== dragged) place(dragged, before)
        dragged = ''
      }
      each.ondragend = () => { dragged = '' }
      if (here) { each.setAttribute('aria-current', 'page'); each.setAttribute('aria-haspopup', 'dialog') }
      return each
    }), ...(shows().begins && !groups.some(({ conversations }) => conversations.some(({ id }) => id === current)) ? [make('button', { type: 'button', className: 'tab', ariaCurrent: 'page' }, make('span', {}, 'New'))] : []),
    make('button', { type: 'button', id: 'new', className: 'tab', ariaLabel: 'New conversation', title: 'New conversation', onclick: () => open(null, groupId) }, '+'))
    strip.scrollLeft = before
    if (was !== String(current)) strip.querySelector('[aria-current]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    strip.dataset.current = String(current)
    // What waits in other groups.
    const others = groups.filter(({ id }) => id !== groupId).flatMap(({ conversations }) => conversations)
    const most = /** @type {const} */ (['asks', 'failed', 'news']).find((mark) => others.some((one) => one.mark === mark))
    document.getElementById('chats')?.querySelector('.mark')?.remove()
    if (most) document.getElementById('chats')?.append(dot(most))
  }
  /** What was drawn last: nothing is drawn anew without a reason, or a phone loses its place and its taps. */
  let drawn = ''
  function show() {
    const now = JSON.stringify([groups, shows()])
    if (now === drawn) return
    drawn = now
    drawStrip()
    const list = document.querySelector('dialog .groups')
    if (list) fillList(list)
  }

  /** @param {any} list */
  function fillList(list) {
    const closed = new Set([...list.querySelectorAll('details:not([open])')].map(({ dataset }) => dataset.id))
    const { id: current } = shows()
    const box = () => list.closest('dialog')
    list.replaceChildren(...groups.map((group) => {
      const more = button('⋯', () => groupMenu(group), 'more')
      more.setAttribute('aria-label', `More for the group ${group.name}`)
      const marks = [...new Set(group.conversations.map(({ mark }) => mark))].filter(Boolean)
      const part = make('details', { open: !closed.has(group.id) }, make('summary', {}, make('strong', {}, group.name), ...marks.map(dot)),
        make('ul', {}, ...group.conversations.map((tab) => {
          const go = make('button', { type: 'button', onclick: () => { box()?.close(); open(tab.id) } }, make('span', {}, tab.title), ...(tab.mark ? [make('span', { className: 'soft' }, dot(tab.mark), ` ${WORDS[tab.mark]}`)] : []))
          if (tab.id === current) go.setAttribute('aria-current', 'true')
          const menu = button('⋯', () => tabMenu(tab), 'more')
          menu.setAttribute('aria-label', `More for ${tab.title}`)
          return make('li', {}, go, menu)
        }), make('li', {}, make('button', { type: 'button', className: 'soft', onclick: () => { box()?.close(); open(null, group.id) } }, '+ New conversation'))))
      part.dataset.id = group.id
      return make('section', {}, part, more)
    }))
  }
  /** @param {Group} group */
  function groupMenu({ id, name, conversations }) {
    const box = dialog(make('h1', {}, name), make('div', { className: 'menu' },
      button('Rename', () => nameDialog('Name of this group', name, '', (now) => tell({ type: 'rename-group', group: id, name: now }))),
      ...(!conversations.length && groups.length > 1 ? [button('Remove this group', () => { box.close(); tell({ type: 'remove-group', group: id }) })] : [])), button('Close', () => box.close()))
  }
  function listDialog() {
    const list = make('div', { className: 'groups' })
    fillList(list)
    const search = make('input', { type: 'search', placeholder: 'Search in all of them', maxLength: 200, autocomplete: 'off', enterKeyHint: 'search' })
    search.setAttribute('aria-label', 'Search in all conversations')
    const hits = make('div', { className: 'hits', hidden: true })
    hits.setAttribute('aria-live', 'polite')
    /** @type {any} */
    let soon
    search.oninput = () => {
      clearTimeout(soon)
      const words = search.value.trim()
      hits.hidden = !words
      list.hidden = Boolean(words)
      soon = setTimeout(() => { if (words) { hits.dataset.words = words; tell({ type: 'search', id: ++searches, text: words }) } }, 200)
    }
    const box = dialog(make('h1', {}, 'Conversations'), search, hits, list, make('div', { className: 'row' },
      button('New group', () => nameDialog('Name of the new group', '', '', (name) => { tell({ type: 'new-group', name }); open(null, null) })),
      button('Archive', () => tell({ type: 'archived' })),
      ...(shows().id ? [button('Outside tools', () => tell({ type: 'tools', conversation: shows().id })), button('Allowed', () => tell({ type: 'allowed', conversation: shows().id }))] : []), button('Usage', () => { usageDialog(); tell({ type: 'usage' }) }), button('Close', () => box.close())))
  }
  /** The number of the last search: an older answer is not shown any more. */
  let searches = 0
  /** Without most of the signs that only give a text its form. @param {string} text */
  const bare = (text) => text.replace(/<\/?[a-z][^<>]*>|[*`#|]+/gi, '')
  /** @param {{ id: number, hits: { conversation: string, title: string, archived: boolean, item: number | null, before: string, match: string, after: string }[], more: boolean }} answer */
  function found({ id, hits, more }) {
    const box = /** @type {any} */ (document.querySelector('dialog .hits'))
    if (!box || id !== searches) return
    const words = box.dataset.words
    box.replaceChildren(...(hits.length ? [make('ul', {}, ...hits.map(({ conversation, title, archived, item, before, match, after }) => make('li', {},
      make('button', { type: 'button', onclick: () => { box.closest('dialog').close(); open(conversation, undefined, item === null ? undefined : { item, words }) } },
        make('strong', {}, title, ...(archived ? [make('small', { className: 'soft' }, ' in the archive')] : [])),
        ...(item === null ? [] : [make('span', { className: 'soft' }, bare(before), make('mark', {}, match), bare(after))])))))] : [make('p', { className: 'soft' }, 'Nothing found.')]),
      ...(more ? [make('p', { className: 'soft' }, 'There is more. Another word makes the list shorter.')] : []))
  }
  /** @param {{ id: string, title: string, usedAt: number }[]} all */
  function archiveDialog(all) {
    const box = dialog(make('h1', {}, 'Archive'), all.length ? make('ul', {}, ...all.map(({ id, title, usedAt }) => make('li', {},
      make('button', { type: 'button', onclick: () => { box.close(); open(id) } }, make('span', {}, title), make('span', { className: 'soft' }, new Date(usedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))))))
      : make('p', {}, 'Nothing in it.'), button('Close', () => box.close()))
  }
  /** Null: not known yet. @param {{ name: string, state: string, tools: number, cards?: boolean }[] | null} servers */
  function toolsDialog(servers) {
    /** @type {Record<string, string>} */
    const STATE = { connected: 'connected', failed: 'does not work', 'needs-auth': 'needs signing in, in the terminal with /mcp', pending: 'is connecting', disabled: 'switched off' }
    const box = dialog(make('h1', {}, 'Outside tools'), servers?.length ? make('ul', { className: 'tools' }, ...servers.map(({ name, state, tools, cards }) => make('li', {},
      make('div', {}, make('span', {}, name), make('span', { className: 'soft' }, `${STATE[state] ?? state}${tools ? `, ${tools} ${tools === 1 ? 'tool' : 'tools'}` : ''}`),
        ...(cards === undefined ? [] : [make('label', { className: 'check' }, make('input', { type: 'checkbox', checked: cards, onchange: (/** @type {any} */ { target }) => tell({ type: 'card-server', conversation: shows().id, name, may: target.checked }) }), ' May show cards: small pages of its own')])))))
      : make('p', {}, servers ? 'None are connected.' : 'Claude tells this once it has started in this conversation. Send a message first.'),
      make('p', { className: 'soft' }, 'These are the tools that Claude itself has. Add or remove them in the terminal, with claude mcp.'), button('Close', () => box.close()))
  }
  /** What Claude does not ask again in this conversation. @param {string[]} rules */
  function allowedDialog(rules) {
    const box = dialog(make('h1', {}, 'Allowed without asking'),
      rules.length ? make('ul', { className: 'allowed' }, ...rules.map((rule) => make('li', {}, make('code', {}, rule), button('Take back', () => tell({ type: 'take-back', conversation: shows().id, rule })))))
        : make('p', {}, 'Nothing now.'),
      make('p', { className: 'soft' }, 'What you allowed in this conversation with “do not ask again”. It ends by itself when Claude is started anew. What stands in Claude’s own settings is not here: see that in the terminal, with /permissions.'), button('Close', () => box.close()))
  }
  /** How much is used. Without an answer yet: that it is asked. @param {{ limits: { kind: string, percent: number, until: string | null, of: string, severity: string }[], extra: { used: number, most: number | null, currency: string } | null } | null} [usage] */
  function usageDialog(usage) {
    /** @type {any} */
    const open = document.getElementById('usage')
    // The answer, while the person looks at something else by now.
    if (usage !== undefined && !open) return
    /** @type {Record<string, string>} */
    const NAMES = { session: 'Last five hours', weekly_all: 'This week', weekly_scoped: 'This week' }
    /** @param {string} until */
    const when = (until) => new Date(until).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })
    /** @param {number} cents @param {string} currency */
    const money = (cents, currency) => { const as = new Intl.NumberFormat(undefined, { style: 'currency', currency }); return as.format(cents / 10 ** (as.resolvedOptions().maximumFractionDigits ?? 2)) }
    const inside = usage === undefined ? [make('p', {}, 'Asking Claude…')]
      : !usage ? [make('p', {}, 'Claude cannot tell now. Try again in a while. It never can when you pay per use, with a key.')]
      : [...usage.limits.map(({ kind, percent, until, of, severity }) => {
        const bar = make('i')
        bar.style.width = `${Math.min(100, Math.max(0, percent))}%`
        return make('div', { className: severity === 'normal' ? 'limit' : 'limit high' },
          make('p', {}, make('span', {}, `${NAMES[kind] ?? kind.replaceAll('_', ' ')}${of ? `, ${of}` : ''}`), make('strong', {}, `${Math.round(percent)}%`)),
          make('div', { className: 'bar', ariaHidden: 'true' }, bar), ...(until ? [make('small', { className: 'soft' }, `Begins again ${when(until)}`)] : []))
      }), ...(usage.limits.length ? [] : [make('p', {}, 'There is no limit that Claude knows of.')]),
      ...(usage.extra ? [make('p', {}, `Paid on top: ${money(usage.extra.used, usage.extra.currency)}${usage.extra.most === null ? '' : ` of ${money(usage.extra.most, usage.extra.currency)}`}`)] : [])]
    if (open) return open.replaceChildren(...inside)
    const box = dialog(make('h1', {}, 'Used of your subscription'), make('div', { id: 'usage', role: 'status' }, ...inside), button('Close', () => box.close()))
  }
  /** @param {string} id @param {string} title */
  function deleteDialog(id, title) {
    const box = dialog(make('h1', {}, `Delete “${title}”?`),
      make('p', {}, 'It is removed from home base for good. Claude keeps a copy of its own on this machine, which stays.'),
      make('div', { className: 'row' }, button('Delete', () => { box.close(); tell({ type: 'delete', conversation: id }) }, 'main'), button('Cancel', () => box.close())))
  }
  /** @type {any} */ (document.getElementById('chats')).onclick = listDialog
  return {
    show, dialog, archiveDialog, deleteDialog, toolsDialog, allowedDialog, usageDialog, found,
    set(/** @type {Group[]} */ now) { groups = now; show() },
    has: (/** @type {string} */ id) => Boolean(find(id)),
    news: (/** @type {string | null} */ id) => find(id)?.mark === 'news',
  }
} })
