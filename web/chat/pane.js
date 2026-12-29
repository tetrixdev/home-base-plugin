/**
 * Beside the chat, or over it where there is no room: the overview of who works on what, and the
 * pages that Claude shows. In a conversation with a team on a wide screen its place is always there,
 * so nothing of the chat moves when something comes in it. Elsewhere it opens when somebody presses.
 *
 * A page is of Claude, which can be misled by what it reads. So it first stands there without its
 * scripts, and can do nothing. "Run" gives them to it, in a locked frame that reaches nothing of ours.
 */

/** @typedef {{ id: number, helper: string, role: string, title: string, began: number, ended: number | null, how: 'works' | 'done' | 'failed' | 'stopped' | 'cut', result: string }} Stretch */
/** @typedef {{ id: number, title: string, path: string, at?: number, files: { id: string }[] }} Page */
/** @typedef {{ conversation: string | null, team: boolean, worked: boolean, known: boolean, work: import('./work.js').Work[] }} Now */
/** @typedef {{ helper?: string, words: string }} Asked */
Object.assign(window, { chatPane: (/** @type {{ make: any, button: any, dialog: any, tell: (message: object) => void, notice: (words: string) => void, whole: (id: string) => Promise<ArrayBuffer>, end: (work: any) => void, asks: () => Asked[], answer: () => void, lasted: (ms?: number) => string, inOrder: (box: any, rows: any[]) => void, free: () => boolean }} */ { make, button, dialog, tell, notice, whole, end, asks, answer, lasted, inOrder, free }) => {
  const { chatRole } = /** @type {any} */ (window)
  const pane = /** @type {HTMLElement} */ (document.getElementById('pane'))
  const opener = /** @type {HTMLButtonElement} */ (document.getElementById('team'))
  const text = /** @type {HTMLElement} */ (document.getElementById('text'))
  const wide = matchMedia('(min-width: 75rem)')
  /** As far back as the picture of the work goes. */
  const SPAN = 8 * 3600_000
  /** @type {Now} */
  let now = { conversation: null, team: false, worked: false, known: false, work: [] }
  /** @type {{ stretches: Stretch[], pages: Page[] }} */
  let known = { stretches: [], pages: [] }
  /** A person opened it. */
  let opened = false
  /** The page that it shows, instead of the overview. newer: it was shown again since. @type {{ page: Page, frame: any, runs: boolean, newer: Page | null } | null} */
  let showing = null
  /** What we asked the overview for last. */
  let asked = ''

  const head = make('header')
  const needs = make('section'), works = make('section'), done = make('section'), time = make('section', { className: 'time' })
  const overview = make('div', { className: 'overview' }, needs, works, done, time)
  const body = make('div', { className: 'page' })
  pane.append(head, overview, body)

  /** Whether its place is there without anybody asking for it. */
  const stays = () => now.team && wide.matches
  const visible = () => stays() || opened

  // --- the overview ---

  const line = (/** @type {string} */ role, /** @type {string} */ title) => make('span', {}, ...(role ? [make('b', {}, chatRole(role)), ' '] : []), title)
  /** Rows of who is at work stay the same elements, so that none goes from under a finger. @type {Map<string, { row: any, name: any, small: any, clock: any, from: number }>} */
  const rows = new Map()
  function drawWork() {
    const all = now.work.filter(({ kind, over }) => kind !== 'timer' && !over)
    for (const id of rows.keys()) if (!all.some((one) => one.id === id)) rows.delete(id)
    const title = works.querySelector('h2') ?? make('h2', {}, 'At work')
    inOrder(works, [title, ...all.map((work) => {
      let one = rows.get(work.id)
      if (!one) {
        const name = make('div'), small = make('small', { className: 'soft' }), clock = make('time'), stop = button('End', () => end(work))
        stop.setAttribute('aria-label', `End ${work.title}`)
        rows.set(work.id, one = { name, small, clock, from: 0, row: make('div', { className: 'item' }, make('div', {}, name, small), clock, stop) })
      }
      one.from = Date.now() - work.lasts
      // Its role is known a moment later than that it is there.
      one.name.replaceChildren(line(work.role ?? '', work.title || 'Helper'))
      one.small.textContent = work.now || (work.kind === 'helper' ? 'Just began' : 'Command in the background')
      return one.row
    }), ...(all.length ? [] : [works.querySelector('p') ?? make('p', { className: 'soft' }, 'Nobody now.')])])
    tick()
  }
  const tick = () => { for (const { clock, from } of rows.values()) clock.textContent = lasted(Date.now() - from) }
  setInterval(() => { if (visible() && !showing) tick() }, 1000)
  let needed = ''
  function drawNeeds() {
    const open = asks()
    // Not anew without a reason, or a press on its button is lost.
    if (JSON.stringify(open) === needed) return
    needed = JSON.stringify(open)
    needs.replaceChildren(make('h2', {}, 'Needs you'), ...(open.length ? open.map(({ helper, words }) => make('div', { className: 'item asks' }, make('div', {}, make('span', {}, words), make('small', { className: 'soft' }, helper ? `Helper: ${helper}` : 'Claude'))))
      : [make('p', { className: 'soft' }, 'Nothing now.')]), ...(open.length ? [button('Answer', () => { close(); answer() }, 'main')] : []))
    opener.querySelector('.mark')?.remove()
    if (open.length) opener.append(make('i', { className: 'mark asks' }, '?'))
  }
  const HOW = { works: '', done: '', failed: 'Failed', stopped: 'Ended', cut: 'Cut off; may have got further than shown' }
  const clock = (/** @type {number | undefined | null} */ at) => at ? new Date(at).toLocaleString(undefined, { ...(Date.now() - at > 12 * 3600_000 && { weekday: 'short' }), hour: 'numeric', minute: '2-digit' }) : ''
  function drawDone() {
    const live = new Set(now.work.filter(({ over }) => !over).map(({ id }) => id))
    // Of each helper how it ended last; one that was woken is at work again.
    const last = [...new Map(known.stretches.map((one) => [one.helper, one])).values()].filter(({ helper, ended }) => ended && !live.has(helper))
    const all = [...last.map((one) => ({ at: one.ended ?? 0, row: () => make('div', { className: `item ${one.how}` },
      make('div', {}, line(one.role, one.title), make('small', { className: 'soft' }, [HOW[one.how], one.result.split('\n')[0]].filter(Boolean).join(': ') || 'Done')), make('time', {}, clock(one.ended)),
      ...(one.result ? [button('Read', () => { const box = dialog(make('h1', {}, one.title), make('div', { className: 'result' }, one.result), button('Close', () => box.close(), 'main')) })] : [])) })),
    ...known.pages.map((page) => ({ at: page.at ?? 0, row: () => make('div', { className: 'item' }, make('div', {}, line('Page', page.title)), make('time', {}, clock(page.at)), button('Open', () => open(page))) }))]
    done.replaceChildren(make('h2', {}, 'Finished'), ...(all.length ? all.sort((a, b) => b.at - a.at).map(({ row }) => row()) : [make('p', { className: 'soft' }, 'Nothing yet.')]))
  }
  /** Each helper a line, its work a bar. Only where there is room. */
  function drawTime() {
    const until = Date.now()
    const recent = known.stretches.filter(({ ended }) => !ended || ended > until - SPAN)
    time.hidden = !wide.matches || recent.length < 2
    if (time.hidden) return
    const from = Math.max(until - SPAN, Math.min(...recent.map(({ began }) => began)))
    const part = (/** @type {number} */ at) => Math.max(0, Math.min(100, (at - from) / Math.max(1, until - from) * 100))
    const helpers = [...new Set(recent.map(({ helper }) => helper))]
    time.replaceChildren(make('h2', {}, 'Over time'), ...helpers.map((helper) => {
      const own = recent.filter((one) => one.helper === helper)
      const [{ role, title } = { role: '', title: '' }] = own
      return make('div', { className: 'bar' }, make('span', { title }, chatRole(role) || title), make('div', {}, ...own.map(({ began, ended, how }) => {
        const bar = make('i', { className: how, title: `${title}\n${clock(began)} to ${ended ? clock(ended) : 'now'}` })
        bar.style.left = `${part(began)}%`
        bar.style.width = `${Math.max(.6, part(ended ?? until) - part(began))}%`
        return bar
      })))
    }), make('div', { className: 'bar soft' }, make('span'), make('div', { className: 'ends' }, make('span', {}, clock(from)), make('span', {}, 'now'))))
  }

  // --- a page ---

  /** The frame it stands in now, for the messages below. @param {Page} page @param {boolean} runs */
  async function fill(page, runs) {
    const mine = showing = { page, frame: null, runs, newer: null }
    drawHead()
    body.replaceChildren(make('p', { className: 'soft' }, 'Loading…'))
    draw()
    try {
      const html = new TextDecoder().decode(await whole(page.files[0]?.id ?? ''))
      if (showing !== mine) return
      const frame = make('iframe', { title: page.title })
      mine.frame = frame
      if (runs) {
        frame.sandbox = 'allow-scripts'
        const ready = (/** @type {MessageEvent} */ { source, data }) => {
          if (!frame.isConnected) return removeEventListener('message', ready)
          if (source !== frame.contentWindow || data?.locked !== true) return
          removeEventListener('message', ready)
          const { port1, port2 } = new MessageChannel()
          port1.onmessage = ({ data: at }) => { if (mine === showing && typeof at === 'number') pressedIn(at) }
          frame.contentWindow?.postMessage({ html, now: performance.now() }, '*', [port2])
        }
        addEventListener('message', ready)
        frame.src = '../locked.html'
      } else {
        // No scripts, no forms, no way out. The rules of this page hold in it as well, so it loads nothing.
        frame.setAttribute('sandbox', '')
        frame.srcdoc = html
      }
      body.replaceChildren(frame)
    } catch (error) {
      if (showing === mine) body.replaceChildren(make('p', { className: 'soft' }, /** @type {Error} */ (error).message))
    }
  }
  function drawHead() {
    const back = button(stays() || showing ? '← Overview' : '← Chat', () => { if (showing) { showing = null; body.replaceChildren(); draw() } else close() })
    const away = stays() ? [] : [button('Close', close)]
    head.className = showing ? '' : 'short'
    if (!showing) return head.replaceChildren(make('strong', {}, 'Overview'), ...away)
    const { page, runs, newer } = showing
    // Over the chat nothing else tells of it.
    const asked = !wide.matches && asks().length > 0 ? [button('Claude asks you', () => { close(); answer() }, 'main')] : []
    head.replaceChildren(make('div', { className: 'row' }, ...asked, ...(now.team || now.worked ? [back] : []),
      ...(newer ? [button('Newer version', () => fill(newer, false), 'main')] : []),
      // The old one is not kept, so it cannot be begun again.
      ...(runs ? [button('Stop it', () => fill(newer ?? page, false))] : newer ? [] : [button('Run', () => fill(page, true), 'main')]), ...away),
    make('strong', {}, page.title),
    make('small', { className: 'soft' }, `Made by Claude. Home base asks for nothing in here, so type no password or key. ${runs ? 'It runs: what is in it, and what you type in it, could reach the internet.' : 'It stands still until you press Run.'}`))
  }
  /** @param {Page} page */
  function open(page) {
    opened = true
    void fill(page, false)
  }
  function close() {
    opened = false
    showing = null
    body.replaceChildren()
    draw()
  }

  // A page that runs must not take over the typing: what is meant for Claude would go into it. So it only keeps
  // it when a person went there: with Tab, or with a press, which the locked frame tells and the page cannot make up.
  const BLINK = 500
  const touch = matchMedia('(any-pointer: coarse)').matches
  let over = false
  pane.addEventListener('pointerenter', () => { over = true })
  pane.addEventListener('pointerleave', () => { over = false })
  let tabbed = -Infinity, typed = -Infinity, left = -Infinity, came = -Infinity, pressed = -Infinity
  /** When the typing was last taken back from the page. */
  let taken = -Infinity
  /** Those times lately, without a press that explains them. A page that goes on with it would still get some of the keys. @type {number[]} */
  let grabs = []
  const GRABS = 3, LATELY = 5000
  /** The field of ours that has the typing, or had it last. @type {HTMLElement | null} */
  let field = null
  const isField = (/** @type {any} */ one) => one instanceof HTMLElement && one.matches('input, textarea, [contenteditable]')
  addEventListener('keydown', ({ key, isTrusted }) => { if (isTrusted) key === 'Tab' ? tabbed = performance.now() : typed = performance.now() }, true)
  if (isField(document.activeElement)) field = /** @type {HTMLElement} */ (document.activeElement)
  document.addEventListener('focusin', ({ target }) => { if (isField(target)) { field = /** @type {HTMLElement} */ (target); came = performance.now() } })
  document.addEventListener('focusout', ({ target }) => { if (target === field) left = performance.now() })
  const within = () => showing?.runs && showing.frame && document.activeElement === showing.frame
  addEventListener('blur', () => setTimeout(() => {
    const now = performance.now()
    if (!showing || !within() || now - left > BLINK || now - tabbed < BLINK || pressed > came) return
    taken = now
    ;(field?.isConnected ? field : text).focus()
    grabs = [...grabs.filter((at) => now - at < LATELY), now]
    if (grabs.length < GRABS) return
    grabs = []
    void fill(showing.newer ?? showing.page, false)
    notice('The page was stopped: it kept taking over what you type. Look whether anything is missing in your text.')
  }))
  /** at: when a press in the page began, by our clock. A mouse gives the typing to the page as it goes down, and is told of only when it is up again. @param {number} at */
  function pressedIn(at) {
    pressed = at
    const now = performance.now()
    // Not after a key: a space that was meant for Claude could have come there just before the typing was taken back.
    if (!(over || touch) || document.activeElement !== field || taken < at || taken - at > BLINK || now - typed < BLINK) return
    pressed = now
    grabs = []
    showing?.frame?.focus()
  }

  // --- all of it ---

  let drawn = ''
  function draw() {
    const is = visible()
    pane.hidden = !is
    document.body.classList.toggle('beside', is && wide.matches)
    // Of what lies under it nothing can be pressed or read out.
    document.body.classList.toggle('covered', is && !wide.matches)
    // The list above the text box says the same. What is planned for later stands only there.
    document.body.classList.toggle('listed', is && wide.matches && !showing && !now.work.some(({ kind }) => kind === 'timer'))
    opener.hidden = is || !(now.team || now.worked) || now.conversation === null
    drawNeeds()
    if (!is) return
    overview.hidden = showing !== null
    body.hidden = !showing
    const looks = JSON.stringify([showing?.page.files[0]?.id, showing?.runs, showing?.newer?.files[0]?.id, stays(), now.worked, !wide.matches && asks().length > 0])
    if (looks !== drawn) { drawn = looks; drawHead() }
    // Asked for again when a helper began or ended.
    const wants = JSON.stringify([now.conversation, now.known, now.work.filter(({ kind }) => kind === 'helper').map(({ id, over }) => [id, over])])
    if (now.conversation && now.known && wants !== asked) { asked = wants; tell({ type: 'overview', conversation: now.conversation }) }
    if (!showing) drawWork()
  }
  wide.addEventListener('change', () => { drawn = ''; draw(); drawTime() })
  setInterval(() => { if (visible() && !showing) drawTime() }, 30_000)
  opener.onclick = () => { opened = true; draw() }
  return {
    /** @param {Now} given */
    show(given) {
      if (given.conversation !== now.conversation) {
        opened = false
        showing = null
        asked = ''
        known = { stretches: [], pages: [] }
        body.replaceChildren()
        rows.clear()
        drawDone()
        drawTime()
      }
      now = given
      draw()
    },
    /** @param {{ conversation: string, stretches: Stretch[], pages: Page[] }} message */
    receive({ conversation, stretches, pages }) {
      if (conversation !== now.conversation) return
      known = { stretches, pages }
      drawDone()
      drawTime()
    },
    /** What stands in the conversation. @param {Page} page */
    card: (page) => make('div', { className: 'shown-page' }, make('div', {}, make('strong', {}, page.title), make('small', { className: 'soft' }, `Page of Claude, from ${page.path}`)), button('Open', () => open(page))),
    /** Shown while this conversation is open. live: just now, and not while the connection was away. @param {Page} page @param {boolean} live */
    arrived(page, live) {
      asked = ''
      if (showing?.page.id === page.id) showing.newer = page
      // By itself only where its place was free, and where it takes nothing away from who is busy with something.
      else if (live && stays() && !showing && !over && free()) return void fill(page, false)
      draw()
    },
  }
} })
