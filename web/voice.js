/**
 * The microphone. The chat's frame may not use it, so it asks this page, which sends the sound to
 * the server and hands back the words. Nothing listens unless a person pressed, and that shows.
 */

/** Below this there is no sound at all, not even of a quiet room. */
const SILENCE = 0.002
/** @type {Record<string, string>} */
const NO_MICROPHONE = {
  NotAllowedError: 'This page may not use the microphone. Allow it in the browser, in the settings for this website, and press again.',
  NotFoundError: 'This device has no microphone, or the browser cannot find it.',
  NotReadableError: 'The microphone cannot be used now. Perhaps another program has it.',
}

/** Why there is no microphone, in words. @param {unknown} error */
export function whyNot(error) {
  const { name } = /** @type {Error} */ (error)
  if (!NO_MICROPHONE[name]) console.error(error)
  return NO_MICROPHONE[name] ?? 'This browser cannot give the microphone to this page.'
}
/**
 * One microphone, opened. With `plays` also a speaker, in the same sound of the browser, so that
 * it can keep what it plays out of what it hears; it is told whether that goes on.
 * @param {(sound: ArrayBuffer, loudest: number) => void} heard @param {() => void} lost @param {(on: boolean) => void} [plays]
 */
export async function microphone(heard, lost, plays) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  /** @type {AudioContext | undefined} */
  let audio
  const close = () => {
    for (const track of stream.getTracks()) track.stop()
    if (audio?.state !== 'closed') void audio?.close()
  }
  try {
    audio = new AudioContext({ latencyHint: 'interactive' })
    await audio.audioWorklet.addModule(new URL('sound.js', import.meta.url))
    const node = new AudioWorkletNode(audio, 'sound', { numberOfOutputs: 0 })
    node.port.onmessage = ({ data }) => heard(data.sound, data.loudest)
    audio.createMediaStreamSource(stream).connect(node)
    /** @type {AudioWorkletNode | undefined} */
    let speaker
    if (plays) {
      speaker = new AudioWorkletNode(audio, 'speaker', { numberOfInputs: 0, outputChannelCount: [1] })
      speaker.connect(audio.destination)
    }
    await audio.resume()
    if (plays) audio.onstatechange = () => { if (audio?.state !== 'closed') plays(audio?.state === 'running') }
    // Unplugged, or taken back in the browser.
    for (const track of stream.getTracks()) track.onended = lost
    return {
      close,
      mute: (/** @type {boolean} */ on) => { for (const track of stream.getTracks()) track.enabled = !on },
      play: (/** @type {ArrayBuffer} */ sound) => speaker?.port.postMessage(sound, [sound]),
      wake: async () => { try { await audio?.resume() } catch { /* it stays as it was, and that shows */ } },
      /** A soft sign, for who does not look at the screen. */
      beep() {
        if (!audio) return
        const tone = audio.createOscillator()
        const volume = audio.createGain()
        volume.gain.setValueAtTime(0.08, audio.currentTime)
        volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.15)
        tone.frequency.value = 660
        tone.connect(volume).connect(audio.destination)
        tone.start()
        tone.stop(audio.currentTime + 0.15)
      },
    }
  } catch (error) {
    close()
    throw error
  }
}

/** The language of the browser, until the person chooses. */
export const language = () => localStorage.getItem('speaks') ?? (/^nl\b/i.test(navigator.language) ? 'dutch' : 'english')

/** What is going on now, if anything. @typedef {{ on: boolean, end: () => void, finish: () => void, send: (message: object) => void }} Line @type {Line | null} */
let line = null

/** @param {(path: string, body: object) => Promise<any>} ask @param {(message: object) => void} tell */
function dictate(ask, tell) {
  /** @type {(ArrayBuffer | string)[]} */
  let early = []
  /** @type {WebSocket | null} */
  let socket = null
  let closeMicrophone = () => {}
  let loudest = 0
  let ended = false
  let hears = false
  let listens = false
  const say = (/** @type {object} */ message) => tell({ voice: { language: language(), ...message } })
  const send = (/** @type {ArrayBuffer | string} */ what) => { if (socket?.readyState === 1) socket.send(what); else if (!ended) early.push(what) }
  const end = () => {
    ended = true
    early = []
    closeMicrophone()
    socket?.close()
    if (line === mine) line = null
  }
  const problem = (/** @type {string} */ why, /** @type {string | undefined} */ offer = undefined) => { if (!ended) { end(); say({ doing: 'off', why, offer }) } }
  /** @type {Line} */
  const mine = {
    on: true, end,
    send: (message) => send(JSON.stringify(message)),
    finish() {
      if (!mine.on) return
      mine.on = false
      closeMicrophone()
      say({ doing: 'writing' })
      send('{"type":"finish"}')
    },
  }
  line = mine
  say({ doing: 'starting' })
  send(JSON.stringify({ type: 'listen', language: language() }))
  void (async () => {
    // The first words count too, so not one after the other.
    const listening = (async () => {
      try {
        const { close } = await microphone((sound, level) => {
          if (!mine.on || ended) return
          loudest = Math.max(loudest, level)
          send(sound)
          say({ level })
        }, () => problem('The microphone stopped. Press again to go on.'))
        if (ended || !mine.on) close()
        else { closeMicrophone = close; hears = true; say({ hears, doing: listens ? 'listening' : undefined }) }
      } catch (error) {
        problem(whyNot(error))
      }
    })()
    try {
      const { ticket } = await ask('sections/voice/ticket', {})
      if (ended) return
      socket = new WebSocket(`${location.origin.replace('http', 'ws')}/live/voice`, ['home-base', ticket])
      socket.onopen = () => { for (const each of early.splice(0)) socket?.send(each) }
      socket.onclose = () => problem('The connection with home base was lost while you were dictating. Those words are gone; press again.')
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data)
        if (message.type === 'listening') { listens = true; if (hears && mine.on) say({ doing: 'listening' }) }
        else if (message.type === 'trust') say({ trust: message.folder })
        else if (message.type === 'problem') problem(message.why, message.offer)
        else if (message.type === 'text') {
          end()
          say({ doing: 'off', text: message.text, why: message.why ?? (message.text ? undefined : loudest < SILENCE ? 'No sound came from the microphone. Is it switched off, or is another one chosen in the browser?' : 'Claude heard no words. Try again, a little closer to the microphone.') })
        }
      }
    } catch (error) {
      problem(/** @type {Error} */ (error).message)
    }
    await listening
  })()
}
/** The missing programs, on the server. @param {(path: string, body: object) => Promise<any>} ask @param {(message: object) => void} tell */
export async function fetchPrograms(ask, tell) {
  const say = (/** @type {object} */ message) => tell({ voice: { language: language(), ...message } })
  say({ doing: 'fetching' })
  try {
    const { ticket } = await ask('sections/voice/ticket', {})
    const socket = new WebSocket(`${location.origin.replace('http', 'ws')}/live/voice`, ['home-base', ticket])
    let answered = false
    socket.onopen = () => socket.send('{"type":"fetch"}')
    socket.onmessage = ({ data }) => {
      const { type, why, offer } = JSON.parse(data)
      if (type === 'fetching') return
      answered = true
      socket.close()
      say({ doing: 'off', ...(type === 'fetched' ? { ready: true } : { why, offer }) })
    }
    socket.onclose = () => { if (!answered) say({ doing: 'off', why: 'The connection with home base was lost. Press again.', offer: 'fetch' }) }
  } catch (error) {
    say({ doing: 'off', why: /** @type {Error} */ (error).message, offer: 'fetch' })
  }
}

/** What the chat asks. @param {any} data @param {(path: string, body: object) => Promise<any>} ask @param {(message: object) => void} tell */
export function voice({ voice: what, language: chosen, yes }, ask, tell) {
  if (what === 'start' && !line) dictate(ask, tell)
  else if (what === 'stop') line?.finish()
  else if (what === 'trust') line?.send({ type: 'trust', yes: yes === true })
  else if (what === 'fetch') void fetchPrograms(ask, tell)
  else if (what === 'language' && (chosen === 'dutch' || chosen === 'english')) localStorage.setItem('speaks', chosen)
}
/** The chat is not on the page any more. */
export const hangUp = () => line?.end()
// Another tab or program in front: nobody sees that it listens. The words so far still come.
document.addEventListener('visibilitychange', () => { if (document.hidden) line?.finish() })
addEventListener('pagehide', hangUp)
