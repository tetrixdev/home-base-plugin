/**
 * The page around a small page that Claude made. That one stands in a locked frame that can reach
 * nothing, and asks here for items. Here is the sign-in, so here it is decided what is passed on;
 * the server decides again what this page may reach.
 *
 * A change is shown at once, kept here until the server has it, and sent again when the connection
 * is back, also after a reload. So a list can be ticked off in a shop.
 */

/** @typedef {'own' | 'shared'} Where */
/** One change that the server may not have yet. key: under which it is kept. @typedef {{ key: string, page: { where: Where, id: number }, where: Where, items?: any[], ids?: (number | string)[], failed?: number }} Change */
/** @typedef {{ where: Where, given: any, items: any[] }} Known */
const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const main = byId('page')
/** How long after a press a page may change something. */
const PRESS = 2000
const LOOK = 3000
const UNSENT = 'unsent:'
/** How often a change may make the server stumble before it is given up, so that it does not hold up all others. */
const TRIES = 5
const here = new URL('.', import.meta.url).pathname

class ServerError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
/** @param {string} path @param {object} [body] */
async function ask(path, body) {
  const answer = await fetch(`/api/${path}`, {
    headers: { 'X-Home-Base-Key': localStorage.getItem('key') ?? '', ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000),
  }).catch(() => { throw new ServerError(0, 'No connection with home base.') })
  const value = await answer.json().catch(() => ({}))
  if (!answer.ok) throw new ServerError(answer.status, value.error ?? 'Something went wrong.')
  return value
}
const statusOf = (/** @type {unknown} */ error) => error instanceof ServerError ? error.status : -1
/** @param {string} tag @param {Record<string, any>} [properties] @param {...(Node | string)} children @returns {any} */
function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties)
  element.append(...children)
  return element
}
const state = (/** @type {string} */ words) => { byId('state').textContent = words }
function tell(/** @type {string} */ words) {
  byId('told').textContent = words
  byId('told').hidden = !words
}

function signInFirst() {
  main.className = 'start'
  main.replaceChildren(make('h1', {}, 'Please sign in'), make('p', {}, 'Sign in to home base in the other tab. This one then goes on by itself.'),
    make('a', { className: 'button main', href: '/', target: '_blank' }, 'Sign in'))
}
addEventListener('storage', ({ key, newValue }) => { if (key === 'key' && newValue) location.reload() })

async function list() {
  const [{ pages }, { sections: [first] }] = await Promise.all([ask('pages'), ask('me')])
  if (first) {
    const back = /** @type {HTMLAnchorElement} */ (byId('all'))
    back.href = `/#show=${first.id}`
    back.setAttribute('aria-label', `Back to ${first.title}`)
    back.hidden = false
  }
  main.replaceChildren(pages.length ? make('ul', {}, ...pages.map((/** @type {any} */ { where, id, title, by }) => make('li', {},
    make('a', { href: `/page#${where === 'shared' ? 'shared-' : ''}${id}` }, title, make('div', { className: 'soft' }, where === 'shared' ? `Shared, by ${by}` : 'Only yours')))))
    : make('p', { className: 'empty' }, 'There are no pages yet. Ask Claude to make one, such as a grocery list.'))
}

/** @param {{ where: Where, id: number }} page */
async function open(page) {
  const [{ title, html, at, by, reaches }, script, style] = await Promise.all([ask('pages/open', { page }), ...['inside.js', 'inside.css'].map((name) => fetch(here + name).then((answer) => answer.text()))])
  document.title = byId('title').textContent = title
  if (page.where === 'shared') {
    // Someone else's page can draw anything in its frame, also something that looks like us.
    const seen = `seen:${page.id}`
    const newer = localStorage.getItem(seen) && localStorage.getItem(seen) !== at
    byId('from').textContent = `From ${by}${newer ? ', changed since you last opened it' : ''}. Never type a password or key here.`
    byId('from').hidden = false
    localStorage.setItem(seen, at)
  }

  /** What is not sent yet, of all pages, in order. Each under a key of its own, because other tabs add and send too. @returns {Change[]} */
  const unsent = () => Object.keys(localStorage).filter((key) => key.startsWith(UNSENT)).sort().flatMap((key) => {
    try { return [{ ...JSON.parse(localStorage.getItem(key) ?? ''), key }] } catch { return [] }
  })
  const keep = (/** @type {Change} */ { key, ...change }) => localStorage.setItem(key, JSON.stringify(change))
  let made = 0
  const newKey = () => `${UNSENT}${String(Date.now()).padStart(15, '0')}-${String(++made).padStart(6, '0')}-${crypto.randomUUID()}`
  /** What the server said last, per question. @type {Map<string, Known>} */
  const known = new Map()
  let pressed = -Infinity
  const frame = make('iframe', { title })
  frame.sandbox = 'allow-scripts'
  const say = (/** @type {object} */ message) => frame.contentWindow?.postMessage(message, '*')

  /** The answer of the server, with what is not there yet. @param {Known} answer */
  function shown({ where, given, items }) {
    let all = items.map((item) => ({ ...item, data: { ...item.data } }))
    const is = (/** @type {any} */ item, /** @type {any} */ ref) => ref !== undefined && (item.id === ref || item.source === ref)
    for (const change of unsent().filter((one) => one.where === where)) {
      all = all.filter((item) => !change.ids?.some((ref) => is(item, ref)))
      for (const { data = {}, links, parts, id, ...plain } of change.items ?? []) {
        let item = all.find((each) => is(each, id ?? plain.source))
        // A new one that belongs in this answer. Until the server has it, it goes by its own mark.
        if (!item && id === undefined && given.id === undefined && (given.kind ?? plain.kind) === plain.kind && (given.part_of ?? plain.part_of) === plain.part_of)
          all.push(item = { id: plain.source, text: '', part_of: null, data: {} })
        if (!item) continue
        Object.assign(item, plain)
        for (const [name, value] of Object.entries(data)) if (value === null) delete item.data[name]; else item.data[name] = value
      }
    }
    return all
  }
  const fetchItems = async (/** @type {Where} */ where, /** @type {any} */ given) => (await ask('pages/items', { page, where, ask: given })).items
  /** @param {Where} where @param {any} given */
  async function items(where, given) {
    const question = JSON.stringify([where, given])
    try {
      known.set(question, { where, given, items: await fetchItems(where, given) })
    } catch (error) {
      // In a shop without a connection: what was there last.
      if (!known.has(question) || statusOf(error) === 400) throw error
    }
    return shown(/** @type {Known} */ (known.get(question)))
  }

  /** One tab at a time, so that everything goes in the order in which it was done. The others see it from the storage. */
  const send = () => navigator.locks.request('send-unsent', { ifAvailable: true }, async (mine) => { if (mine) await sendAll() })
  async function sendAll() {
    /** The databases that cannot take anything now. The other one goes on. @type {Set<Where>} */
    const wait = new Set()
    const next = () => unsent().find(({ where }) => !wait.has(where))
    for (let change = next(); change; change = next()) {
      const { key, page: of, where, items, ids, failed = 0 } = change
      try {
        await ask(items ? 'pages/save' : 'pages/remove', { page: of, where, items, ids })
      } catch (error) {
        const status = statusOf(error)
        if (status === 401) return state('Not saved: please sign in')
        // Some can never be saved, such as a change of what someone else just removed.
        const never = status >= 400 && status < 500 && status !== 408 && status !== 429
        if (!never && (status !== 500 || failed + 1 < TRIES)) {
          if (status === 500) keep({ ...change, failed: failed + 1 })
          wait.add(where)
          continue
        }
        tell(`Not saved${items?.[0]?.title ? ` ("${items[0].title}")` : ''}: ${/** @type {Error} */ (error).message}`)
      }
      // The answers have to hold it before it goes from here, or it would be gone from the screen for a moment.
      await Promise.all([...known.values()].filter((one) => one.where === where).map(async (one) => { one.items = await fetchItems(where, one.given) })).catch(() => {})
      localStorage.removeItem(key)
    }
    const left = unsent().length
    state(left ? `${left} not sent yet` : '')
    say({ changed: true })
  }
  addEventListener('storage', ({ key }) => { if (key?.startsWith(UNSENT)) say({ changed: true }) })
  /** @param {Pick<Change, 'where' | 'items' | 'ids'>} change */
  function change(change) {
    if (performance.now() - pressed > PRESS) throw new Error('A page can only change something right after a press in it.')
    tell('')
    const items = change.items?.map((item) => item.id === undefined && !item.source ? { ...item, source: `page:${crypto.randomUUID()}` } : item)
    keep({ ...change, ...(items && { items }), page, key: newKey() })
    say({ changed: true })
    send()
    return items?.map(({ id, source }) => id ?? source)
  }
  /** The press comes over another line than the question that follows it, so perhaps a moment later. */
  async function pressCame() {
    for (let i = 0; i < 5 && performance.now() - pressed > PRESS; i++) await new Promise((then) => setTimeout(then, 40))
  }

  /** @type {MessagePort | null} */
  let line = null
  addEventListener('message', async ({ source, data }) => {
    if (source !== frame.contentWindow || !data) return
    if (data.locked === true) {
      if (line) return
      const { port1, port2 } = new MessageChannel()
      line = port1
      port1.onmessage = ({ data: made }) => { pressed = made }
      return frame.contentWindow.postMessage({ html: prepared(html, script ?? '', style ?? '', reaches), now: performance.now() }, '*', [port2])
    }
    const { home, id, where = page.where } = data
    if (where !== 'own' && where !== 'shared') return
    try {
      if (home === 'items') return say({ id, value: await items(where, data.given ?? {}) })
      await pressCame()
      if (home === 'save' && Array.isArray(data.items)) say({ id, value: change({ where, items: data.items }) })
      else if (home === 'remove' && Array.isArray(data.ids)) say({ id, value: change({ where, ids: data.ids }) })
    } catch (error) {
      say({ id, error: /** @type {Error} */ (error).message })
    }
  })
  main.className = 'frame'
  main.replaceChildren(frame)
  frame.src = `${here}../frames/locked.html`

  let seen = ''
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  async function look() {
    clearTimeout(timer)
    if (document.visibilityState === 'visible') {
      try {
        const latest = await ask('pages/latest', { page })
        if (latest.at !== at) return location.reload()
        if (unsent().length) await send()
        else state('')
        const now = JSON.stringify(latest)
        if (seen && seen !== now) say({ changed: true })
        seen = now
      } catch (error) {
        const count = unsent().length
        if (statusOf(error) === 401) return count ? state('Not saved: please sign in') : signInFirst()
        state(count ? `${count} not sent yet` : 'No connection')
      }
    }
    clearTimeout(timer)
    timer = setTimeout(look, LOOK)
  }
  addEventListener('online', look)
  document.addEventListener('visibilitychange', look)
  look()
}

/**
 * Only the scripts that are in the page as it was saved get this one-time code. Text that comes in
 * later, such as a note with HTML in it, does not have it, so a script in there never runs.
 * @param {string} html @param {string} script @param {string} style @param {string[]} reaches
 */
function prepared(html, script, style, reaches) {
  const code = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
  const page = new DOMParser().parseFromString(html, 'text/html')
  for (const each of page.querySelectorAll('script')) each.setAttribute('nonce', code)
  const element = (/** @type {string} */ tag, /** @type {Record<string, string>} */ attributes, text = '') => {
    const made = page.createElement(tag)
    for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value)
    made.textContent = text
    return made
  }
  page.head.prepend(element('meta', { charset: 'utf-8' }), element('meta', { 'http-equiv': 'Content-Security-Policy', content: `script-src 'nonce-${code}'; base-uri 'none'` }),
    element('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }), element('style', {}, style), element('script', { nonce: code, 'data-reaches': JSON.stringify(reaches) }, script))
  return `<!doctype html>${page.documentElement.outerHTML}`
}

async function start() {
  const [, shared, id] = /^#(shared-)?(\d+)$/.exec(location.hash) ?? []
  byId('all').hidden = !id
  try {
    if (!localStorage.getItem('key')) return signInFirst()
    if (id) await open({ where: shared ? 'shared' : 'own', id: Number(id) })
    else await list()
  } catch (error) {
    if (statusOf(error) === 401) return signInFirst()
    main.className = 'start'
    main.replaceChildren(make('p', { className: 'message' }, /** @type {Error} */ (error).message), make('button', { type: 'button', onclick: () => location.reload() }, 'Try again'))
  }
}
addEventListener('hashchange', () => location.reload())
start()
