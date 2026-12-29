/**
 * A call with Claude. It belongs to a conversation in the chat, but its bar and its sound are of
 * this page, so it goes on while the person looks at something else here.
 */
import { language, microphone, whyNot } from './voice.js'

/** The page may be without a connection this long, a little longer than the server waits. */
const PATIENCE = 25_000
/** Without a word from the server for this long, the connection is dead, whatever the browser says. */
const DEAD = 6000
/** @type {Record<string, string>} */
const DOING = { starting: 'Connecting. Wait until Claude listens…', listening: 'Claude listens', thinking: 'Claude is thinking…', speaking: 'Claude is speaking' }

/** @typedef {(path: string, body: object) => Promise<any>} Ask */
/** @type {{ end: () => void } | null} */
let current = null
export const calling = () => current !== null
export const hangUp = () => current?.end()
addEventListener('pagehide', hangUp)

const bar = /** @type {HTMLElement} */ (document.getElementById('call'))
/** @param {string} label @param {() => void} onclick */
const button = (label, onclick, className = '') => Object.assign(document.createElement('button'), { type: 'button', textContent: label, onclick, className })
/** The buttons stay as long as their names do, so what they do may not depend on when they were made. @param {string} text @param {{ doing?: string, small?: string, heard?: string, buttons?: HTMLElement[] }} [more] */
function show(text, { doing = '', small = '', heard = '', buttons = [] } = {}) {
  bar.hidden = !text
  bar.className = doing
  if (!bar.firstChild) bar.append(document.createElement('i'), document.createElement('div'), Object.assign(document.createElement('div'), { className: 'row' }))
  const [, about, row] = /** @type {HTMLElement[]} */ ([...bar.children])
  if (!about || !row) return
  const lines = [text, small, heard]
  if (JSON.stringify(lines) !== about.dataset.shows) {
    about.dataset.shows = JSON.stringify(lines)
    about.replaceChildren(...lines.map((line, i) => Object.assign(document.createElement('p'), { textContent: line, className: i ? 'soft' : '' })).filter((line) => line.textContent))
    // Only what went wrong: each turn read out loud would be in the call.
    if (doing === 'bad') about.firstElementChild?.setAttribute('role', 'alert')
  }
  // Only when others are needed: a button that is made anew loses the press it is in, and is read out again.
  const names = buttons.map(({ textContent }) => textContent).join()
  if (names !== row.dataset.shows) {
    row.dataset.shows = names
    row.replaceChildren(...buttons)
  }
}

/** @param {{ conversation: string, group?: string, folder?: string, mode?: string, model?: object }} where @param {Ask} ask @param {() => void} getPrograms @param {() => void} openSetting @param {() => void} openTerminal */
export function call({ conversation, group, folder, mode, model }, ask, getPrograms, openSetting, openTerminal) {
  if (current) return
  let ended = false
  let muted = false
  let id = ''
  let doing = 'starting'
  let trust = ''
  let away = false
  let playing = true
  /** What Claude does in the conversation, and what it heard last. */
  let work = { works: false, asks: false, heard: '', refused: false, missed: false }
  /** @type {Awaited<ReturnType<typeof microphone>> | null} */
  let sound = null
  /** @type {WebSocket | null} */
  let socket = null
  /** @type {any} */
  let lock = null
  let lastHeard = Date.now()
  let lostSince = 0
  const tell = (/** @type {object} */ message) => { if (socket?.readyState === 1) socket.send(JSON.stringify(message)) }

  const end = (why = '', offer = '') => {
    if (ended) return
    ended = true
    tell({ type: 'hangup' })
    sound?.close()
    socket?.close()
    clearInterval(watch)
    void lock?.release?.().catch(() => {})
    current = null
    show(why, { doing: 'bad', buttons: [...(offer === 'fetch' ? [button('Get them', () => { show(''); getPrograms() }, 'main')] : []), ...(offer === 'terminal' ? [button('Open the terminal', () => { show(''); openTerminal() }, 'main')] : []), button('Close', () => show(''))] })
  }
  const mine = current = { end: () => end() }

  function draw() {
    if (ended) return
    const leave = button('Hang up', () => end(), 'end')
    if (trust) return show(`Claude Code asks once whether it may trust the folder ${trust}`, { small: 'What is in it can tell Claude what to do. Answer yes only if you know it.', buttons: [button('Yes, I trust it', () => { tell({ type: 'trust', yes: true }); trust = ''; draw() }, 'main'), leave] })
    if (!playing) return show('The sound is paused on this device.', { doing: 'bad', buttons: [button('Go on', () => void sound?.wake(), 'main'), leave] })
    const mute = button(muted ? 'Unmute' : 'Mute', () => { muted = !muted; sound?.mute(muted); draw() })
    mute.setAttribute('aria-pressed', String(muted))
    show(away ? 'The connection is gone. Trying again…' : !sound ? 'Asking for your microphone…' : `${DOING[doing]}${muted ? '. You are muted' : ''}`,
      { doing: away || !sound ? 'starting' : doing, heard: work.heard && `Heard: “${work.heard}”`,
        small: work.refused ? 'Claude Code did not do that: it cannot tell whether this server is locked, and then it carries out nothing that is said aloud. You can allow it once, in its own settings.'
          : work.missed ? 'The server stood still for a while, so Claude missed part of what you said. Say it again.'
          : work.asks ? 'Claude asks you something. Answer it in the conversation, with the buttons there.'
          : work.works ? 'Claude is at work. You can go on talking, or hang up: the work goes on.'
          : 'What you ask, Claude does. A second call with the same account, also in a terminal, can disturb this one.',
        buttons: [...(work.refused ? [button('Show me the setting', openSetting, 'main')] : []), mute, ...(work.works ? [button('Stop', () => tell({ type: 'stop' }))] : []), leave] })
  }
  /** The screen stays on: a phone that goes to sleep stops the microphone. */
  async function stayAwake() {
    if (ended || document.hidden || (lock && !lock.released)) return
    try { lock = await navigator.wakeLock?.request('screen') } catch { /* it cannot, or the battery is low */ }
    if (ended) void lock?.release()
  }

  async function connect() {
    const first = !id
    try {
      const { ticket } = await ask('sections/voice/ticket', {})
      if (ended) return
      const line = socket = new WebSocket(`${location.origin.replace('http', 'ws')}/live/voice`, ['home-base', ticket])
      line.binaryType = 'arraybuffer'
      lastHeard = Date.now()
      line.onopen = () => {
        lastHeard = Date.now()
        line.send(JSON.stringify(first ? { type: 'call', conversation, group, folder, mode, model, language: language() } : { type: 'back', call: id }))
      }
      line.onmessage = ({ data }) => {
        lastHeard = Date.now()
        if (data instanceof ArrayBuffer) return sound?.play(data)
        const message = JSON.parse(data)
        if (message.type === 'hungup') return end(message.why, message.offer)
        if (message.type === 'alive') return
        away = false
        lostSince = 0
        if (message.type === 'work') work = message
        if (message.type === 'trust') trust = message.folder
        if (message.type === 'call') {
          // The first time: now what is said is heard.
          if (doing === 'starting' && message.doing === 'listening') sound?.beep()
          ;({ call: id, doing } = message)
          trust = ''
        }
        draw()
      }
      line.onclose = ({ code }) => { if (line === socket) lost(code) }
    } catch (error) {
      if (first) return end(/** @type {Error} */ (error).message)
      lost()
    }
  }
  function lost(code = 0) {
    socket = null
    if (ended) return
    // Never begun, or signed out: there is nothing to come back to.
    if (!id || code === 4401) return end(code === 4401 ? '' : 'There is no connection with home base. Try again.')
    away = true
    lostSince ||= Date.now()
    if (Date.now() - lostSince > PATIENCE) return end('The connection was away too long, so the call has ended.')
    draw()
    setTimeout(() => { if (!ended && !socket) void connect() }, 1000)
  }
  const watch = setInterval(() => {
    if (!socket) return
    // Also one that never opens, or never finishes closing: a browser can wait for minutes.
    if (Date.now() - lastHeard < DEAD) return void (socket.readyState === 1 && tell({ type: 'alive' }))
    const dead = socket
    socket = null
    dead.close()
    lost()
  }, 2000)

  draw()
  void stayAwake()
  void (async () => {
    try {
      const opened = await microphone((piece) => {
        // What waits here for a slow connection would only be heard later and later.
        if (!muted && !away && socket?.readyState === 1 && socket.bufferedAmount < 14_400) socket.send(piece)
      }, () => end('The microphone stopped, so the call has ended.'), (now) => { playing = now; draw() })
      if (ended) return opened.close()
      sound = opened
      // Only now, so that a call without a microphone never begins.
      await connect()
      draw()
    } catch (error) {
      end(whyNot(error))
    }
  })()
  document.addEventListener('visibilitychange', function seen() {
    if (current !== mine) return document.removeEventListener('visibilitychange', seen)
    if (document.hidden) return
    void stayAwake()
    void sound?.wake()
  })
}
