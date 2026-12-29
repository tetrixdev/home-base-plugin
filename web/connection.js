/**
 * The live connection of a section's page with the server. The page runs in a sandboxed frame,
 * so the ticket for it comes from the page around us.
 */

/**
 * @typedef {{
 *   opened(): void, receive(message: any): void,
 *   lost(): void, around?(data: any): void,
 * }} Uses  lost: also when it never came to a connection, or it no longer answers.
 */
/** As long as a ticket works: a connection that is not there by then would be refused as well. */
const TO_CONNECT = 10_000
/** @param {string} section @param {Uses} uses */
function connection(section, { opened, receive, lost, around }) {
  const offline = /** @type {HTMLElement} */ (document.getElementById('offline'))
  /** @type {WebSocket | null} */
  let socket = null
  /** @type {any} */
  let retry
  /** @type {any} */
  let silence
  let failures = 0
  let before = false
  const wantTicket = () => parent.postMessage({ want: 'ticket' }, '*')
  function connect() {
    clearTimeout(retry)
    if (document.hidden) return
    wantTicket()
    // Asked again when no answer or no connection comes of it.
    retry = setTimeout(connect, Math.min(10_000, 1000 * 2 ** failures++))
  }
  const heard = () => {
    clearTimeout(silence)
    silence = undefined
    offline.hidden = true
  }
  /** @param {string} ticket */
  function open(ticket) {
    if (socket && socket.readyState <= 1) return
    const mine = socket = new WebSocket(`${location.origin.replace('http', 'ws')}/live/${section}`, ['home-base', ticket])
    // No more tickets while this one is on its way. A network can also swallow it, and then nothing ever comes back.
    clearTimeout(retry)
    const late = setTimeout(() => { gone(mine); mine.close() }, TO_CONNECT)
    mine.onopen = () => {
      clearTimeout(late)
      if (mine !== socket) return mine.close()
      failures = 0
      before = true
      opened()
    }
    mine.onmessage = ({ data }) => {
      if (mine !== socket) return
      heard()
      receive(JSON.parse(data))
    }
    mine.onclose = ({ code }) => {
      clearTimeout(late)
      gone(mine, code === 4401)
    }
  }
  /** @param {WebSocket} mine @param {boolean} [signedOut] */
  function gone(mine, signedOut) {
    if (mine !== socket) return
    socket = null
    clearTimeout(silence)
    silence = undefined
    // The page around us shows what to do.
    if (signedOut) return parent.postMessage({ signedOut: true }, '*')
    offline.hidden = !before
    lost()
    clearTimeout(retry)
    retry = setTimeout(connect, Math.min(10_000, 250 * 2 ** failures++))
  }
  /** @param {object} message */
  function tell(message) {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message))
  }
  /** A phone that slept, or changed networks, can hold a dead connection without knowing. */
  function check() {
    if (document.hidden) return
    if (!socket) return connect()
    if (socket.readyState !== 1 || silence) return
    tell({ type: 'alive' })
    silence = setTimeout(() => {
      const dead = socket
      socket = null
      silence = undefined
      dead?.close()
      offline.hidden = false
      lost()
      failures = 0
      connect()
    }, 4000)
  }
  setInterval(check, 10_000)
  addEventListener('online', check)
  document.addEventListener('visibilitychange', () => { failures = 0; check() })
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data) return
    // How much of its top right corner the page around this one uses.
    if (typeof data.corner === 'string') document.documentElement.style.setProperty('--corner', data.corner)
    around?.(data)
    if (data.ticket) open(data.ticket)
  })
  wantTicket()
  retry = setTimeout(connect, 2000)
  return { tell, here: () => socket?.readyState === 1 }
}
