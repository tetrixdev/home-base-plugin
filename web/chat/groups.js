/**
 * The conversations of the group the person is in, as tabs, and the windows about them; the list of
 * the groups is in list.js. The server says what there is and what goes on in each; this only shows it and passes on what is chosen.
 */

/** @typedef {{ id: string, title: string, at: number, planned?: boolean, mark: '' | 'asks' | 'busy' | 'failed' | 'news' }} Tab */
/** @typedef {{ id: string, name: string, away: boolean, closed: number, conversations: Tab[] }} Group */
/** @typedef {{ make: any, button: any, openTerminal: (className?: string) => any, tell: (message: object) => void, open: (id: string | null, group?: string | null, at?: { item: number, words: string }) => void, shows: () => { id: string | null, group: string, begins: boolean }, inOrder: (box: any, rows: any[]) => void, keep: (away: boolean) => void }} Around */
Object.assign(window, { chatGroups: (/** @type {Around} */ { make, button, openTerminal, tell, open, shows, inOrder, keep }) => {
  /** @type {Group[]} */
  let groups = []
  const strip = /** @type {HTMLElement} */ (document.getElementById('tabs'))
  const closed = /** @type {HTMLElement} */ (document.getElementById('closed'))
  const touch = matchMedia('(pointer: coarse)').matches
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
      button('Close this conversation', () => { box.close(); shut({ id, title, mark, planned }) })), button('Cancel', () => box.close()))
  }
  /** Out of the tabs; it stays under Closed. @param {Pick<Tab, 'id' | 'title' | 'mark' | 'planned'>} tab */
  function shut({ id, mark, planned }) {
    const works = mark === 'busy' || mark === 'asks'
    if (!works && !planned) return archive(id)
    const sure = dialog(make('h1', {}, works ? 'Claude is still at work here' : 'Claude has something planned here'), make('p', {}, works ? 'If you close this conversation, it stops.' : 'If you close this conversation, its timer will not come.'),
      make('div', { className: 'row' }, button('Stop and close', () => { sure.close(); archive(id) }, 'main'), button('Cancel', () => sure.close())))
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

  /** The name of a tab is changed in its own place, with a mouse. @param {Tab} tab @param {any} at */
  function rename(tab, at) {
    const box = make('input', { type: 'text', className: 'name', value: tab.title, maxLength: 100, autocomplete: 'off' })
    box.setAttribute('aria-label', 'Name of this conversation')
    naming = true
    const done = (/** @type {boolean} */ save) => {
      if (!naming) return
      naming = false
      if (save && box.value.trim() !== tab.title) tell({ type: 'rename', conversation: tab.id, name: box.value })
      drawn = ''
      show()
    }
    box.onkeydown = (/** @type {KeyboardEvent} */ event) => { if (!event.isComposing) event.key === 'Enter' ? done(true) : event.key === 'Escape' && done(false) }
    box.onblur = () => done(true)
    at.replaceWith(box)
    box.focus()
    box.select()
  }
  let naming = false
  /** The tab that is being dragged. */
  let dragged = ''
  function drawStrip() {
    const { id: current, group: groupId } = shows()
    const group = groups.find(({ id }) => id === groupId)
    const tabs = group?.conversations ?? []
    const before = strip.scrollLeft
    // Also when it gets its name, and with that its width.
    const was = strip.dataset.current, at = `${current} ${tabs.find(({ id }) => id === current)?.title}`
    strip.replaceChildren(...tabs.map((tab) => {
      const here = tab.id === current
      const each = make('button', { type: 'button', className: 'tab', title: touch ? tab.title : `${tab.title}\nDouble-click to rename, right-click for more`,
        onclick: (/** @type {MouseEvent} */ { detail }) => { if (!here) open(tab.id); else if (touch && detail < 2) tabMenu(tab) },
        oncontextmenu: (/** @type {Event} */ event) => { event.preventDefault(); tabMenu(tab) } },
        ...(tab.mark ? [dot(tab.mark)] : []), make('span', {}, tab.title), ...(here && touch ? [make('b', { ariaHidden: 'true' }, '⋯')] : []))
      const box = make('div', { className: 'tabbed' }, each)
      if (!touch) {
        box.ondblclick = (/** @type {any} */ { target }) => { if (target.closest('.tab')) rename(tab, box.querySelector('.tab')) }
        const cross = make('button', { type: 'button', className: 'shut', title: 'Close', onclick: () => shut(tab) }, '✕')
        cross.setAttribute('aria-label', `Close ${tab.title}`)
        box.append(cross)
      }
      each.draggable = true
      each.ondragstart = (/** @type {any} */ { dataTransfer }) => { dragged = tab.id; dataTransfer.effectAllowed = 'move'; dataTransfer.setData('text/plain', tab.title) }
      const leave = () => box.classList.remove('before', 'after')
      /** On its right half: after it. @param {any} event */
      const after = (event) => { const { left, width } = each.getBoundingClientRect(); return event.clientX > left + width / 2 }
      each.ondragover = (/** @type {any} */ event) => {
        if (!dragged || dragged === tab.id) return
        event.preventDefault()
        leave()
        box.classList.add(after(event) ? 'after' : 'before')
      }
      each.ondragleave = leave
      each.ondrop = (/** @type {any} */ event) => {
        event.preventDefault()
        leave()
        if (!dragged || dragged === tab.id) return
        const before = after(event) ? tabs[tabs.indexOf(tab) + 1]?.id : tab.id
        if (before !== dragged) place(dragged, before)
        dragged = ''
      }
      each.ondragend = () => { dragged = '' }
      if (here) { each.setAttribute('aria-current', 'page'); if (touch) each.setAttribute('aria-haspopup', 'dialog') }
      return box
    }), ...(shows().begins && !groups.some(({ conversations }) => conversations.some(({ id }) => id === current)) ? [make('div', { className: 'tabbed' }, make('button', { type: 'button', className: 'tab', ariaCurrent: 'page' }, make('span', {}, 'New')))] : []),
    make('button', { type: 'button', id: 'new', className: 'tab', ariaLabel: 'New conversation', title: 'New conversation', onclick: () => open(null, groupId) }, '+'))
    strip.scrollLeft = before
    if (was !== at) strip.querySelector('[aria-current]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    strip.dataset.current = at
    closed.hidden = !group?.closed
    closed.replaceChildren(make('span', {}, 'Closed'), ` ${group?.closed ?? 0}`)
    closed.title = `${group?.closed} closed in this group`
    closed.onclick = () => tell({ type: 'archived', group: groupId })
  }
  /** What was drawn last: nothing is drawn anew without a reason, or a phone loses its place and its taps. */
  let drawn = ''
  function show() {
    list.show(groups)
    if (naming) return
    const group = groups.find(({ id }) => id === shows().group)
    // Without the times, or every word of Claude would draw the tabs anew.
    const now = JSON.stringify([group && { ...group, conversations: group.conversations.map(({ at: _, ...tab }) => tab) }, shows(), groups.length])
    if (now === drawn) return
    drawn = now
    drawStrip()
  }

  /** What belongs to no message, from the header. */
  function moreDialog() {
    const { id } = shows()
    const act = (/** @type {string} */ label, /** @type {() => void} */ work) => button(label, () => { box.close(); work() })
    const box = dialog(make('div', { className: 'menu' }, act('Usage', () => { usageDialog(); tell({ type: 'usage' }) }),
      ...(id ? [act('Outside tools', () => tell({ type: 'tools', conversation: id })), act('Allowed without asking', () => tell({ type: 'allowed', conversation: id }))] : []),
      act('All closed conversations', () => tell({ type: 'archived' }))), button('Close', () => box.close()))
    box.classList.add('corner')
  }
  /** Of one group: a press opens it as a tab again. Of all: to look at first. @param {{ id: string, title: string, usedAt: number }[]} all @param {string | null} group */
  function archiveDialog(all, group) {
    const box = dialog(make('h1', {}, group ? 'Closed in this group' : 'Closed'), all.length ? make('ul', {}, ...all.map(({ id, title, usedAt }) => {
      const bin = button('✕', () => deleteDialog(id, title), 'more')
      bin.setAttribute('aria-label', `Delete ${title}`)
      return make('li', {}, make('button', { type: 'button', onclick: () => { box.close(); if (group) tell({ type: 'restore', conversation: id }); open(id) } }, make('span', {}, title), make('span', { className: 'soft' }, new Date(usedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))), bin)
    })) : make('p', {}, 'Nothing in it.'), button('Close', () => box.close()))
    if (!group) return
    box.classList.add('under')
    // Under its button.
    box.style.marginLeft = `${Math.max(8, Math.min(closed.getBoundingClientRect().left, innerWidth - box.offsetWidth - 8))}px`
  }
  /** Null: not known yet. @param {{ name: string, state: string, tools: number, cards?: boolean }[] | null} servers */
  function toolsDialog(servers) {
    /** @type {Record<string, string>} */
    const STATE = { connected: 'connected', failed: 'does not work', 'needs-auth': 'needs signing in, in the terminal with /mcp', pending: 'is connecting', disabled: 'switched off' }
    const box = dialog(make('h1', {}, 'Outside tools'), servers?.length ? make('ul', { className: 'tools' }, ...servers.map(({ name, state, tools, cards }) => make('li', {},
      make('div', {}, make('span', {}, name), make('span', { className: 'soft' }, `${STATE[state] ?? state}${tools ? `, ${tools} ${tools === 1 ? 'tool' : 'tools'}` : ''}`),
        ...(cards === undefined ? [] : [make('label', { className: 'check' }, make('input', { type: 'checkbox', checked: cards, onchange: (/** @type {any} */ { target }) => tell({ type: 'card-server', conversation: shows().id, name, may: target.checked }) }), ' May show cards: small pages of its own')])))))
      : make('p', {}, servers ? 'None are connected.' : 'Claude tells this once it has started in this conversation. Send a message first.'),
      make('p', { className: 'soft' }, 'These are the tools that Claude itself has. Add or remove them in the terminal, with claude mcp.'), make('div', { className: 'row' }, openTerminal(''), button('Close', () => box.close())))
  }
  /** What Claude does not ask again in this conversation. @param {string[]} rules */
  function allowedDialog(rules) {
    const box = dialog(make('h1', {}, 'Allowed without asking'),
      rules.length ? make('ul', { className: 'allowed' }, ...rules.map((rule) => make('li', {}, make('code', {}, rule), button('Take back', () => tell({ type: 'take-back', conversation: shows().id, rule })))))
        : make('p', {}, 'Nothing now.'),
      make('p', { className: 'soft' }, 'What you allowed in this conversation with “do not ask again”. It ends by itself when Claude is started anew. What stands in Claude’s own settings is not here: see that in the terminal, with /permissions.'), make('div', { className: 'row' }, openTerminal(''), button('Close', () => box.close())))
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
      make('p', {}, 'You can restore it for 30 days, from Recently deleted at the bottom of the list of groups.'),
      make('div', { className: 'row' }, button('Delete', () => { box.close(); tell({ type: 'delete', conversation: id }) }, 'main'), button('Cancel', () => box.close())))
  }
  /** @type {any} */ (document.getElementById('more')).onclick = moreDialog
  const list = /** @type {any} */ (window).chatList({ make, button, dialog, mark: dot, inOrder, tell, open, shows, keep })
  return {
    show, dialog, archiveDialog, deleteDialog, toolsDialog, allowedDialog, usageDialog, found: list.found, thrown: list.thrown, begin: list.begin,
    set(/** @type {Group[]} */ now) { groups = now; show() },
    has: (/** @type {string} */ id) => Boolean(find(id)),
    news: (/** @type {string | null} */ id) => find(id)?.mark === 'news',
  }
} })
