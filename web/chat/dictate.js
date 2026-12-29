/**
 * The microphone button and the line above the box that says what goes on. The microphone itself
 * is with the page around us. The words belong to the conversation in which the button was pressed.
 */

/** @typedef {{ doing?: 'off' | 'starting' | 'listening' | 'writing' | 'fetching', hears?: true, language: string, level?: number, trust?: string, text?: string, why?: string, offer?: string, ready?: true }} Told */
Object.assign(window, { chatDictate: (/** @type {{ make: any, button: any, around: (message: object) => void, place: () => string, changed: () => void, land: (key: string, words: string, at: number) => void, cursor: () => number }} */ { make, button, around, place, changed, land, cursor }) => {
  const line = /** @type {HTMLElement} */ (document.getElementById('dictating'))
  const microphone = /** @type {any} */ (document.getElementById('microphone'))
  const words = make('span', {})
  const level = make('meter', { max: 1 })
  level.setAttribute('aria-hidden', 'true')
  const language = make('select', {}, make('option', { value: 'dutch' }, 'Nederlands'), make('option', { value: 'english' }, 'English'))
  language.setAttribute('aria-label', 'Language you speak')
  const more = make('div', { className: 'row' })
  line.append(make('div', { className: 'now' }, words, level, language), more)

  /** @type {Told['doing'] & string} */
  let doing = 'off'
  let hears = false
  /** The folder Claude asks about, until that is answered. */
  let asks = ''
  /** Where the words go: the conversation, and once another is on the page, the place in its text. */
  let key = ''
  /** @type {number | null} */
  let at = null
  /** After this language was chosen halfway. */
  let again = false

  /** @param {string} text @param {...any} buttons */
  function show(text, ...buttons) {
    line.hidden = !text
    if (words.textContent !== text) words.textContent = text
    more.replaceChildren(...buttons)
    more.hidden = !buttons.length
    const speaks = doing === 'starting' || doing === 'listening'
    line.classList.toggle('bad', doing === 'off' && Boolean(text))
    level.hidden = !speaks || Boolean(asks)
    // Also after no words were heard: it can have been the wrong one.
    language.hidden = speaks ? Boolean(asks) : doing !== 'off' || buttons.length > 1
    microphone.classList.toggle('on', speaks)
    microphone.disabled = doing === 'writing' || doing === 'fetching'
    microphone.setAttribute('aria-pressed', String(speaks))
    microphone.setAttribute('aria-label', speaks ? 'Stop dictating' : 'Dictate')
    changed()
  }
  const elsewhere = () => key === place() ? '' : ' in the other conversation'
  const answer = (/** @type {boolean} */ yes) => () => {
    asks = ''
    around({ voice: 'trust', yes })
    sayDoing()
  }
  const sayDoing = () => asks ? show(`Claude Code asks once whether it may trust the folder ${asks}. Answer yes only if you know what is in it.`, button('Yes, I trust it', answer(true), 'main'), button('No', answer(false))) : show(doing === 'starting' ? (hears ? 'Speak now. Claude is starting and catches up.' : 'Asking for your microphone…')
    : doing === 'listening' ? 'Listening. Press again to stop.'
      : doing === 'writing' ? `Writing down what you said${elsewhere()}…` : doing === 'fetching' ? 'Getting the sound programs. This can take a minute…' : '')
  function start() {
    key = place()
    at = null
    around({ voice: 'start' })
  }
  microphone.onclick = () => {
    if (doing === 'off') start()
    else around({ voice: 'stop' })
  }
  // Keeps the cursor, and the phone's keyboard as it was.
  microphone.onpointerdown = microphone.onmousedown = (/** @type {Event} */ event) => event.preventDefault()
  language.onchange = () => {
    around({ voice: 'language', language: language.value })
    // What was said so far was in the other language.
    if (doing !== 'off') { again = true; around({ voice: 'stop' }) }
  }

  /** @param {Told} told */
  function receive({ doing: now, hears: hearing, language: chosen, level: loud, trust, text, why, offer, ready }) {
    if (loud !== undefined) return void (level.value = Math.sqrt(loud))
    language.value = chosen
    if (now) { doing = now; asks = '' }
    if (now === 'starting') hears = false
    if (hearing) hears = true
    if (text) land(key, text, at ?? cursor())
    if (doing === 'off' && again) {
      again = false
      // Only if nothing went wrong, and the person is still there.
      if (text !== undefined && key === place()) return start()
    }
    if (trust && doing !== 'writing') asks = trust
    if (doing !== 'off') return sayDoing()
    if (ready) return show('The sound programs are there. Press the microphone to dictate.', button('Close', () => show('')))
    if (why) return show(why, ...(offer === 'fetch' ? [button('Get them', () => around({ voice: 'fetch' }), 'main')] : []), ...(offer === 'terminal' ? [button('Open the terminal', () => around({ go: 'terminal' }), 'main')] : []), button('Close', () => show('')))
    show('')
  }
  return {
    receive,
    /** Speaking, or the words still have to come. */
    busy: () => doing !== 'off' && doing !== 'fetching' && key === place(),
    /** To another conversation: what was said so far still goes to this one. Called before the box changes. @param {string} to */
    leave(to) {
      if (doing === 'off' || doing === 'fetching' || key !== place() || to === key) return
      at = cursor()
      around({ voice: 'stop' })
    },
    /** The conversation got another name. @param {string} from @param {string} to */
    moved(from, to) { if (key === from) key = to },
  }
} })
