/**
 * Cards: small pages that a tool brings along to show what it did (MCP Apps, version 2026-01-26).
 * Such a page is of someone else. It comes only from a server that the person allowed, only after
 * "Show", one at a time, and over the chat: nothing of the chat can be pressed while it is there.
 * Around it is an edge of ours with the name of the server. It stands in a locked frame, and what
 * it asks for comes here as messages. One press in it gives one thing: a tool of its own server,
 * an address, or words for the message box, which the person has to take over.
 */
Object.assign(window, { chatCards: (/** @type {{ make: any, button: any, dialog: any, notice: (words: string) => void, here: () => boolean, tell: (message: object) => void, open: (url: string, server: string) => void, write: (words: string) => void }} */ { make, button, dialog, notice, here, tell, open, write }) => {
  const { steady, guarded } = /** @type {any} */ (window)
  /** How long a press counts, and how often a card may read without one. */
  const PRESS = 2000
  const READS = 60
  /** pressed: when that was, if it was not used yet. busy: what a press asked for is not answered yet. @typedef {{ item: number, conversation: string, given: any, frame: any, offer: any, asks: any, stopped: any, line: MessagePort | null, pressed: number, busy: boolean, reads: number }} Card */
  /** @type {Card | null} */
  let card = null
  /** Asked for, and not here yet. */
  let wanted = 0
  /** Asked of the server, and not answered yet. @type {Map<number, { of: Card, id: any, pressed: boolean }>} */
  const waiting = new Map()
  let last = 0
  let asking = false
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const context = () => ({ theme: dark.matches ? 'dark' : 'light' })
  const say = (/** @type {Card} */ to, /** @type {object} */ message) => to.frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
  dark.addEventListener('change', () => { if (card) say(card, { method: 'ui/notifications/host-context-changed', params: context() }) })

  /** Uses up the press. It can come a moment after the question, because it comes over another line. @param {Card} by */
  async function press(by) {
    for (let i = 0; i < 5; i++) {
      if (card !== by) throw new Error('Closed.')
      if (performance.now() - by.pressed < PRESS) return void (by.pressed = -Infinity)
      await new Promise((then) => setTimeout(then, 40))
    }
    throw new Error('Only after a press.')
  }
  /** What a card may ask. A thrown error is its answer. @type {Record<string, (by: Card, params: any, id: any) => any>} */
  const MAY = {
    ping: () => ({}),
    'ui/initialize': ({ frame }, { protocolVersion }) => ({
      protocolVersion: protocolVersion ?? '2026-01-26', hostInfo: { name: 'home-base', version: '1' }, hostCapabilities: { openLinks: {}, serverTools: {} },
      hostContext: { ...context(), displayMode: 'inline', availableDisplayModes: ['inline'], containerDimensions: { width: frame.clientWidth, maxHeight: Math.round(innerHeight * .7) }, locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    }),
    'ui/request-display-mode': () => ({ mode: 'inline' }),
    async 'ui/open-link'(by, { url }) {
      if (!/^https?:\/\//i.test(url)) throw new Error('Only web addresses.')
      await press(by)
      open(url, by.given.server)
      return {}
    },
    async 'ui/message'(by, { content }) {
      const words = [content].flat().filter((part) => part?.type === 'text').map(({ text }) => String(text)).join('\n').trim().slice(0, 10_000)
      await press(by)
      if (!words) return {}
      const take = button('Put it there', () => { if (card === by) close(); write(words) }, 'main')
      const lines = words.split('\n').length
      by.offer.replaceChildren(make('p', {}, `${by.given.server} offers this for your message box${lines > 1 ? ` (${lines} lines)` : ''}:`),
        make('pre', { tabIndex: 0 }, words.replace(/\n\s*\n\s*\n/g, (gap) => `\n[${gap.split('\n').length - 2} empty lines]\n`)), make('div', { className: 'row' }, guarded(take)))
      by.offer.hidden = false
      return {}
    },
    async 'tools/call'(by, { name, arguments: given }, id) {
      const reads = by.given.reads.includes(name) && by.reads > 0
      if (reads) by.reads--
      else await press(by).catch((error) => {
        // It followed something, and nobody has pressed for a while: what it shows may be old.
        if (card === by && !by.reads) by.stopped.hidden = false
        throw error
      })
      if (!here()) throw new Error('No connection with home base.')
      if (!reads) by.busy = true
      waiting.set(++last, { of: by, id, pressed: !reads })
      tell({ type: 'card-call', conversation: by.conversation, item: by.item, call: last, name, given })
    },
  }
  addEventListener('message', async ({ source, data }) => {
    const by = card
    // Of the one that is open: after closing, nothing it still asks counts.
    if (!by || !data || !by.frame.contentWindow || source !== by.frame.contentWindow) return
    if (data.locked === true) {
      // Once, before anything of the card runs: whoever has the other end of this line can say that there was a press.
      if (by.line) return
      const { port1, port2 } = new MessageChannel()
      by.line = port1
      // The whole card is as one button. It moves by itself, so only that it is there counts.
      const rule = steady(() => card === by ? 'here' : '')
      const look = () => { if (card === by && !rule.look()) requestAnimationFrame(look) }
      requestAnimationFrame(look)
      port1.onmessage = ({ data: made }) => {
        if (by.busy || !rule.counts(made)) return
        by.pressed = performance.now(); by.reads = READS
        by.stopped.hidden = true
      }
      return by.frame.contentWindow.postMessage({ html: by.given.html, now: performance.now() }, '*', [port2])
    }
    if (data.jsonrpc !== '2.0' || typeof data.method !== 'string') return
    const { id, method, params } = data
    // It stands over the chat and hangs from its top, so this moves nothing but its own end.
    if (method === 'ui/notifications/size-changed' && params?.height > 0) by.frame.style.height = `${Math.ceil(params.height)}px`
    else if (method === 'ui/notifications/initialized') {
      say(by, { method: 'ui/notifications/tool-input', params: { arguments: by.given.input } })
      say(by, { method: 'ui/notifications/tool-result', params: by.given.result })
    } else if (id !== undefined) {
      try {
        const may = Object.hasOwn(MAY, method) && MAY[method]
        if (!may) return say(by, { id, error: { code: -32601, message: 'Not possible here' } })
        const result = await may(by, params ?? {}, id)
        if (result) say(by, { id, result })
      } catch (error) {
        say(by, { id, error: { code: -32000, message: /** @type {Error} */ (error).message } })
      }
    }
  })
  function close() {
    card?.frame.closest('dialog')?.close()
    card?.line?.close()
    card = null
    wanted = 0
    waiting.clear()
  }
  /** @param {any} message */
  function show({ item, conversation, ...given }) {
    if (typeof given.html !== 'string') return notice('This cannot be shown any more. What the tool said is under its line.')
    close()
    const frame = make('iframe', { className: 'card', title: `${given.tool} (${given.server})` })
    frame.sandbox = 'allow-scripts'
    const offer = make('div', { className: 'offer', hidden: true })
    const asks = make('p', { className: 'asks', role: 'status', hidden: !asking }, 'Claude asks something. Close this to answer.')
    const stopped = make('p', { className: 'asks', role: 'status', hidden: true }, 'This no longer follows what happens, so it can be out of date. Press in it to go on.')
    const now = card = { item, conversation, given, frame, offer, asks, stopped, line: null, pressed: -Infinity, busy: false, reads: READS }
    const box = dialog(make('header', {}, make('div', {}, make('strong', {}, given.server), make('span', { className: 'soft' }, 'Made by this tool, not by Claude or home base')), button('Close', close)), asks, stopped, offer, frame)
    box.classList.add('shown-card')
    box.onclose = () => { box.remove(); if (card === now) close() }
    frame.src = '../locked.html'
  }
  return {
    /** What stands with the tool. @param {number} item @param {string} conversation @param {string} server */
    button: (item, conversation, server) => button(`Show what ${server} made of it`, () => {
      if (!here()) return notice('No connection. Try again when it is back.')
      wanted = item
      tell({ type: 'card', conversation, item })
    }, 'show'),
    close,
    /** Claude waits for an answer, behind the card. @param {boolean} now */
    asking(now) { asking = now; if (card) card.asks.hidden = !now },
    /** @param {any} message */
    receive(message) {
      if (message.type === 'card') return void (message.item === wanted && show(message))
      const { call, result, error } = message
      const asked = waiting.get(call)
      waiting.delete(call)
      if (asked?.pressed) asked.of.busy = false
      if (asked) say(asked.of, { id: asked.id, ...(error ? { error: { code: -32000, message: error } } : { result }) })
    },
    /** The connection is gone. */
    lost() {
      for (const { of, id } of waiting.values()) {
        of.busy = false
        say(of, { id, error: { code: -32000, message: 'No connection with home base.' } })
      }
      waiting.clear()
    },
  }
} })
