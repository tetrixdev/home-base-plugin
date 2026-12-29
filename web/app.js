/** The page around everything: setting up, signing in, the list of devices, and a frame per section. */

import { files } from './files.js'
import { keysScreen } from './keys.js'
import { call, hangUp as endCall } from './call.js'
import { fetchPrograms, hangUp, voice } from './voice.js'

/** @typedef {{ id: string, name: string, createdAt: number, current: boolean }} Device */
/** A computer that a phone let in. @typedef {{ id: string, browser: string, address: string | null, startedAt: number, by: string, current: boolean }} Computer */
/** @typedef {{ sections: { id: string, title: string, frame: string }[], localOnly: boolean, devices: Device[], computers: Computer[], keys: boolean, pages?: number, hint?: string, notice?: string | null, instead?: string, address?: string }} Me */
/** With the chat on, the terminal is only for what the chat cannot do. @param {Me} me @param {string} id */
const isAdvanced = (me, id) => id === 'terminal' && me.sections.some((one) => one.id === 'chat')

const { startRegistration, startAuthentication, browserSupportsWebAuthn } = /** @type {any} */ (window).SimpleWebAuthnBrowser
const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const page = byId('page')
const { guarded } = /** @type {{ guarded: <T extends HTMLElement>(element: T) => T }} */ (/** @type {any} */ (window))
/** Where the files of our own version are. */
const here = new URL('.', import.meta.url).pathname

class ServerError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** @param {string} path @param {object} [body] A body makes it a POST. */
export async function ask(path, body) {
  const answer = await fetch(`/api/${path}`, {
    // The half of the session that only this address can read; the cookie is the other half.
    headers: { 'X-Home-Base-Key': localStorage.getItem('key') ?? '', ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  }).catch(() => { throw new ServerError(0, 'Home base does not answer. Is it still running?') })
  const value = await answer.json().catch(() => ({}))
  if (!answer.ok) throw new ServerError(answer.status, value.error ?? 'Something went wrong.')
  return value
}
/** @param {string} path @param {object} body */
async function signIn(path, body) {
  localStorage.setItem('key', (await ask(path, body)).key)
}

/**
 * @param {string} tag
 * @param {Record<string, any>} [properties]
 * @param {...(Node | string)} children
 * @returns {any}
 */
export function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties)
  element.append(...children)
  return element
}

/** @param {any} error */
function explain(error) {
  if (error.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || error.name === 'InvalidStateError')
    return 'This device already has a passkey for this home base.'
  if (error.name === 'NotAllowedError' || error.name === 'AbortError') return 'The passkey step was cancelled or took too long. Please try again.'
  if (error instanceof ServerError) return error.message
  console.error(error)
  return 'This browser could not use a passkey here.'
}

/**
 * A button that shows what went wrong next to it and cannot be pressed twice.
 * @param {string} label @param {HTMLElement} message @param {() => Promise<void>} work
 */
export function action(label, message, work, className = 'main') {
  const button = make('button', { type: 'button', className }, label)
  button.onclick = async () => {
    button.disabled = true
    message.textContent = ''
    try {
      await work()
    } catch (error) {
      if (error instanceof ServerError && error.status === 401) return void show()
      message.textContent = explain(error)
    } finally {
      button.disabled = false
    }
  }
  return button
}
const onPhone = /iPhone|Android/.test(navigator.userAgent)
/** Whether the browser may have a way to a phone, which needs Bluetooth. Only a clear no counts: many do not say. */
let bluetooth = !onPhone
const bluetoothKnown = (async () => {
  const can = await /** @type {any} */ (window).PublicKeyCredential?.getClientCapabilities?.()
  if (can?.hybridTransport === false) bluetooth = false
})().catch(() => {})

/** Asks the browser for the phone route: it, or Windows, then shows a QR code. Only a wish; the server checks every answer the same. @param {any} optionsJSON */
const forPhone = (optionsJSON) => ({ ...optionsJSON, hints: ['hybrid'] })
/** The attachment is for browsers that do not know hints. @param {any} optionsJSON */
const newOnPhone = (optionsJSON) => forPhone({
  ...optionsJSON, authenticatorSelection: { ...optionsJSON.authenticatorSelection, authenticatorAttachment: 'cross-platform' },
})
/** @param {any} optionsJSON @param {boolean} phone */
const createPasskey = (optionsJSON, phone) => startRegistration({ optionsJSON: phone ? newOnPhone(optionsJSON) : optionsJSON })
/** @param {any} optionsJSON @param {boolean} phone */
const usePasskey = (optionsJSON, phone) => startAuthentication({ optionsJSON: phone ? forPhone(optionsJSON) : optionsJSON })

/**
 * The normal button and, where that can work, a small one for the passkey on a phone nearby. Only one can be busy.
 * @param {string} label @param {HTMLElement} message @param {(phone: boolean) => Promise<void>} work @param {...HTMLElement} others
 */
function passkeyButtons(label, message, work, ...others) {
  const button = (/** @type {string} */ name, /** @type {boolean} */ phone) => action(name, message, async () => {
    buttons.forEach((each) => { each.disabled = true })
    try { await work(phone) } finally { buttons.forEach((each) => { each.disabled = false }) }
  }, phone ? 'small' : 'main')
  const buttons = [button(label, false)]
  const row = make('div', { className: 'row' }, ...buttons, ...others)
  if (!bluetooth) return row
  const nearby = button('Use my phone over Bluetooth', true)
  buttons.push(nearby)
  return make('div', {}, row,
    make('p', { className: 'soft help' }, nearby, ' The phone and this computer both need Bluetooth on. If there is no QR code, this does not work here.'))
}
/** Whether a phone let this browser in: then it has no passkey, as far as we know. @param {Me} me */
const letIn = (me) => me.computers.some(({ current }) => current)
export const messageLine = () => make('p', { className: 'message', role: 'alert' })
/** @param {string} text */
const typed = (text) => make('code', {}, text)

function deviceName() {
  /** @type {[RegExp, string][]} */
  const names = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android phone'], [/Windows/, 'Windows computer'],
    [/Mac OS/, 'Mac'], [/Linux/, 'Linux computer']]
  return names.find(([pattern]) => pattern.test(navigator.userAgent))?.[1] ?? 'My device'
}
/** @param {string} value */
function nameField(value) {
  const input = make('input', { value, maxLength: 40, autocomplete: 'off' })
  return { input, label: make('label', {}, 'Name for this device', input) }
}

/** @param {...(Node | string)} children */
function startScreen(...children) {
  hangUp()
  endCall()
  framed = null
  page.className = 'start'
  page.replaceChildren(...children)
}

/** @param {string} link */
function setupScreen(link) {
  const message = messageLine()
  const { input, label } = nameField(deviceName())
  startScreen(
    make('h1', {}, 'Welcome'),
    make('p', {}, 'Set up a passkey: your fingerprint, face or device PIN. From then on, only that gets you in. There is no password.'),
    label, message,
    passkeyButtons('Set up my passkey', message, async (phone) => {
      try {
        const passkey = await createPasskey(await ask('setup/options', { link }), phone)
        // The name filled in beforehand is this computer's, and the passkey is then not on it.
        const name = phone && input.value === deviceName() ? 'My phone' : input.value
        await signIn('setup', { link, passkey, name })
      } catch (error) {
        // Someone else may have been first while this page was open.
        if (error instanceof ServerError && error.status === 410 && !(await ask('state')).empty) return await show()
        throw error
      }
      history.replaceState(null, '', '/')
      await show()
    }))
}

/** @param {HTMLElement} message */
function signInButtons(message) {
  return passkeyButtons('Sign in with a passkey', message, async (phone) => {
    const passkey = await usePasskey(await ask('login/options', {}), phone)
    await signIn('login', { passkey })
    history.replaceState(null, '', '/')
    await show()
  }, ...(canLink && !onPhone ? [action('Sign in with my phone', message, byPhoneScreen, '')] : []))
}

/**
 * On the computer: our own QR code, an ordinary link. The phone answers to the server, so no Bluetooth.
 * @template T
 * @param {{ start: () => Promise<{ request: string, secret: string, number: number, link: string }>, message: HTMLElement, back: () => HTMLElement,
 *   collect: (answer: { request: string, secret: string }) => Promise<T | null>, done: (result: T) => Promise<void> }} what collect: null while the phone has not answered.
 * @returns {Promise<HTMLElement>}
 */
async function phoneCode(what) {
  const { start, message, back, collect, done } = what
  const { request, secret, number, link } = await start()
  const drawing = await qrImage(link, 'QR code for your phone')
  const shown = make('div', {},
    make('p', {}, 'Scan this with the camera of your phone. The phone has to have a passkey for this home base.'),
    drawing,
    make('p', { className: 'center' }, 'Then choose this number there:', make('strong', { className: 'number' }, String(number))),
    make('div', { className: 'row' }, back()))
  const look = async () => {
    if (!shown.isConnected) return
    try {
      const result = await collect({ request, secret })
      if (result && shown.isConnected) return void await done(result)
    } catch (error) {
      if (!shown.isConnected) return
      // Otherwise the connection was lost for a moment.
      if (!(error instanceof ServerError) || (error.status >= 400 && error.status < 500 && error.status !== 429)) {
        if (error instanceof ServerError && error.status === 401) return void show()
        message.textContent = explain(error)
        return shown.replaceChildren(make('div', { className: 'row' }, action('New code', message, async () => shown.replaceWith(await phoneCode(what))), back()))
      }
    }
    setTimeout(look, 2000)
  }
  setTimeout(look, 2000)
  return shown
}
async function byPhoneScreen() {
  const message = messageLine()
  const code = await phoneCode({
    message,
    start: () => ask('phone/start', {}),
    back: () => make('button', { type: 'button', onclick: () => show() }, 'Back'),
    collect: async (answer) => (await ask('phone/collect', answer)).key ?? null,
    async done(key) {
      localStorage.setItem('key', key)
      history.replaceState(null, '', '/')
      await show()
    },
  })
  startScreen(make('h1', {}, 'Sign in with your phone'), message, code)
}
/**
 * One change, confirmed with a passkey here or on the phone. A computer that a phone let in has none here.
 * @param {Me} me @param {HTMLElement} box What is in it goes when there is something else to show. @param {string} label
 * @param {{ change: 'add' | 'link' | 'remove' | 'act', id?: string, path: string, body?: object }} what path: where to ask for the passkey step, and to do it.
 * @param {(answer: any) => Promise<void> | void} done @param {...Node} words
 */
export function confirmStep(me, box, label, { change, id, path, body = { id } }, done, ...words) {
  const message = messageLine()
  const doIt = (/** @type {object} */ confirmation) => ask(change === 'add' ? `${path}/options` : path, { ...body, confirmation })
  const byPhone = action('Confirm with my phone', message, async () => {
    const code = await phoneCode({
      message,
      start: () => change === 'act' ? ask(`${path}/phone`, body) : ask('devices/phone', { change, id }),
      back: () => cancelButton(),
      collect: async (answer) => {
        try {
          const result = await doIt(answer)
          return result.waiting ? null : result
        } catch (error) {
          // The answer that said it was removed may have been lost on the way.
          if (id && error instanceof ServerError && error.status === 410 && !(await ask('me')).devices.some((/** @type {Device} */ each) => each.id === id)) return {}
          throw error
        }
      },
      done: async (result) => { await done(result) },
    })
    box.replaceChildren(message, code)
  }, '')
  const buttons = passkeyButtons(label, message, async (phone) => {
    await done(await doIt(await usePasskey(await ask(`${path}/confirm`, body), phone)))
  }, ...(canLink && !onPhone ? [byPhone] : []), cancelButton())
  if (canLink && !onPhone && letIn(me)) {
    const here = /** @type {HTMLElement} */ (buttons.querySelector('button'))
    here.before(byPhone)
    here.className = ''
    here.textContent = 'Confirm here'
    byPhone.className = 'main'
  }
  box.replaceChildren(...words, message, buttons)
}
/** On the phone: the QR code of a computer was opened. @param {string} request @param {boolean} signedIn */
async function allowScreen(request, signedIn) {
  const leave = (/** @type {string} */ label) => make('button', { type: 'button', onclick: () => { history.replaceState(null, '', '/'); show() } }, label)
  /** @param {string} title @param {string} text */
  const end = (title, text) => startScreen(make('h1', {}, title), make('p', {}, text), make('div', { className: 'row' }, leave('Go to home base')))
  /** @type {{ browser: string, address: string | null, askedAt: number, numbers: number[], change?: 'add' | 'link' | 'remove' | 'act', words?: string, device?: { name: string, createdAt: number } }} */
  let asked
  try { asked = await ask('phone/look', { request }) } catch (error) {
    if (error instanceof ServerError && error.status === 410) return end('This code does not work any more', error.message)
    throw error
  }
  const { browser, change, device, words } = asked
  const title = change === 'add' ? `Add a passkey to ${browser}?` : change === 'link' ? `Let ${browser} add another device?` : change === 'remove' ? `Remove ${device?.name}?` : change === 'act' ? words ?? '' : 'Sign in a computer?'
  const message = messageLine()
  const numbers = make('div', { className: 'numbers' }, ...asked.numbers.map((number) => action(String(number), message, async () => {
    const others = [...numbers.children]
    others.forEach((each) => { each.disabled = true })
    try {
      const passkey = await usePasskey(await ask('phone/options', { request, number }), false)
      const { key } = await ask('phone/allow', { request, number, passkey, stay: !signedIn })
      if (key) localStorage.setItem('key', key)
      end('Done', change ? 'Go on at the computer.' : 'The computer is signed in. You can end that under Devices.')
    } catch (error) {
      if (error instanceof ServerError && (error.status === 409 || error.status === 410)) return end(change ? 'Not confirmed' : 'Not signed in', error.message)
      throw error
    } finally {
      others.forEach((each) => { each.disabled = false })
    }
  }, '')))
  startScreen(
    make('h1', {}, title),
    ...(change === 'remove' ? [make('p', {}, `Added ${day(device?.createdAt ?? 0)}. It can no longer get in, and is signed out right away, also on computers it let in.`)] : []),
    make('p', {}, make('strong', {}, browser), make('br'), `Address ${asked.address ?? 'unknown'}`, make('br'),
      `Asked at ${new Date(asked.askedAt).toLocaleTimeString()}`),
    make('p', {}, make('strong', {}, change ? 'Go on only if you yourself asked for this on that computer, just now.' : `Go on only if you yourself opened ${location.host} on that computer.`), ' Anything else may be someone trying to get in as you.'),
    make('p', {}, 'Which number does the computer show? Choose it, and confirm with your passkey.'),
    message, numbers, make('div', { className: 'row' }, leave('Cancel')))
}

function loginScreen() {
  const message = messageLine()
  startScreen(make('h1', {}, 'Home base'), message, signInButtons(message),
    // The same for everyone, so that it does not tell strangers whether this was set up.
    ...(canLink ? [make('p', { className: 'soft help' }, 'No passkey for this address yet? The owner can make a link on the server with ', typed('./home-base link'), ' or ', typed('./home-base reset'), '.')] : []))
}
function deadLinkScreen() {
  const message = messageLine()
  startScreen(
    make('h1', {}, 'This link does not work any more'),
    make('p', {}, 'It was already used, has expired, or was replaced by a newer one. If you set up a passkey here yourself, just sign in.'),
    make('p', {}, make('strong', {}, 'If you did not use it, someone else may have.'),
      ' Run ', typed('./home-base link'), ' on the server. If that says that home base is already set up, and that was not you, run ', typed('./home-base reset'), ': it removes their access and gives you a new link.'),
    message, signInButtons(message))
}

function usedLinkScreen() {
  const message = messageLine()
  startScreen(
    make('h1', {}, 'This link has already been used'),
    make('p', {}, 'If you set up a passkey here yourself, just sign in.'),
    make('p', {}, make('strong', {}, 'If that was not you, someone else may have set this up.'),
      ' Do not put anything in it. Start over by running ', typed('./home-base reset'), ' on the server: that removes their access and gives you a new link.'),
    message, signInButtons(message))
}

function emptyScreen() {
  startScreen(
    make('h1', {}, 'Not set up yet'),
    make('p', {}, 'Open the link that was shown on the server. For a new one, run ', typed('./home-base link'), ' there.'))
}

/** The section last shown, to go back to. A reload stays there; a new tab begins again. */
let last = sessionStorage.getItem('last') ?? ''
/** Where someone begins who did not say where to: the chat, or else the pages. @param {Me} me */
function beginning({ sections, pages }) {
  if (last || sections.some(({ id }) => id === 'chat')) return 'section'
  return pages || (pages === 0 && !sections.length) ? 'pages' : 'section'
}
/** Straight into the first section; the devices are behind a small button on it. @param {Me} me @param {string} [open] @param {{ name: string, about: string }} [wanted] @returns {Promise<void>} */
async function home(me, open, wanted) {
  // The pages are apart from everything here, so that nothing in them is near the chat.
  if (open === 'pages') return location.assign('/page')
  // Not kept in the history, or going back from there would lead there again.
  if (!open && beginning(me) === 'pages') return location.replace('/page')
  const section = me.sections.find(({ id }) => id === (open ?? last)) ?? me.sections[0]
  hangUp()
  framed = null
  if (section?.id !== 'terminal' || open === 'devices') forSetting = false
  document.body.classList.remove('typing')
  if (open === 'keys' && me.keys) return await keysScreen(me, wanted)
  if (!section || open === 'devices') return devicesScreen(me)
  const { id, title, frame } = section
  besides = isAdvanced(me, id)
  // Home base was updated: a page never goes on with files of another version.
  if (!frame.startsWith(here)) return location.reload()
  last = id
  sessionStorage.setItem('last', id)
  page.className = 'frame'
  page.replaceChildren()
  const iframe = make('iframe', { title, src: frame })
  // Without allow-same-origin the frame is a stranger to this page: no session, no storage.
  iframe.sandbox = 'allow-scripts'
  // The first ticket at once: the page inside asks for it only when it is there.
  const ticket = ask(`sections/${id}/ticket`, {})
  ticket.catch(() => {})
  iframe.onload = () => { framed = { ...framed, id, window: iframe.contentWindow } }
  const account = make('button', { type: 'button', id: 'account', title: 'Devices and signing out', onclick: () => show('devices') },
    drawing('0 0 24 24', { circle: { cx: '12', cy: '8', r: '4' }, path: { d: 'M4 20.5c1-4 4-6 8-6s7 2 8 6' } }))
  account.setAttribute('aria-label', 'Devices and signing out')
  const pages = me.pages ? [make('button', { type: 'button', id: 'to-pages', onclick: () => show('pages') }, 'Pages')] : []
  corner = me.pages ? '6.5rem' : '2.9rem'
  page.replaceChildren(iframe, ...pages, account)
  framed = { id, window: iframe.contentWindow, ticket }
}
/** @param {string} viewBox @param {Record<string, Record<string, string>>} parts @returns {any} */
function drawing(viewBox, parts) {
  const element = (/** @type {string} */ tag, /** @type {Record<string, string>} */ attributes) => {
    const made = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value)
    return made
  }
  const svg = element('svg', { viewBox, 'aria-hidden': 'true' })
  svg.append(...Object.entries(parts).map(([tag, attributes]) => element(tag, attributes)))
  return svg
}

/** What a section leaves free at its top right, for the buttons of ours that lie over it. */
let corner = '3.5rem'
/** The section now shown. Only its own window is listened to. @type {{ id: string, window: Window, ticket?: Promise<any> } | null} */
let framed = null
/** The terminal is opened for Claude's setting about voice, and not for the person's own conversation there. */
let forSetting = false
/** The section now shown is not the one that people use, so there has to be a way back in it. */
let besides = false
addEventListener('message', async ({ source, data }) => {
  const from = framed
  if (!from || source !== from.window || !data || typeof data !== 'object') return
  if (data.want === 'ticket') {
    try {
      const early = from.ticket
      delete from.ticket
      const { ticket, files } = await (early ?? ask(`sections/${from.id}/ticket`, {}))
      // Home base was updated while this page was open. What was typed in the chat is kept, in the terminal it is not.
      if (files !== here && from.id === 'chat') return location.reload()
      from.window.postMessage({ ticket, corner, setting: from.id === 'terminal' && forSetting, besides, textSize: Number(localStorage.getItem('textSize')) || undefined, showAway: localStorage.getItem('showAway') === 'true', drafts: from.id === 'chat' ? savedDrafts() : undefined }, '*')
    } catch (error) {
      if (error instanceof ServerError && (error.status === 401 || error.status === 403)) await show()
      // Otherwise the section says that there is no connection, and asks again.
    }
  }
  if (data.signedOut) await show()
  if (data.newer) location.reload()
  const back = (/** @type {object} */ message) => from.window.postMessage(message, '*')
  if (from.id === 'chat' && typeof data.voice === 'string') voice(data, ask, back)
  if (from.id === 'chat' && typeof data.call === 'string') call({ conversation: data.call, group: data.group, folder: data.folder, mode: data.mode, model: data.model }, ask, () => void fetchPrograms(ask, back), () => { forSetting = true; void show('terminal') }, () => void show('terminal'))
  if (from.id === 'chat' && typeof data.file === 'string') await files(data, (message) => from.window.postMessage(message, '*'))
  // What is being typed, for after a reload or when the phone threw the page away. Gone when it is sent, and at signing out.
  if (from.id === 'chat' && typeof data.key === 'string' && 'draft' in data) {
    const { [data.key]: _, ...others } = savedDrafts()
    // The ones used last.
    const kept = Object.entries({ ...others, ...(data.draft && { [data.key]: data.draft }) }).slice(-20)
    try { localStorage.setItem('drafts', JSON.stringify(Object.fromEntries(kept))) } catch { /* no room: then it is only in the box */ }
  }
  if (from.id === 'chat' && data.needsKey && typeof data.needsKey.name === 'string') await show('keys', { name: data.needsKey.name, about: String(data.needsKey.about ?? '') })
  if (data.go === 'terminal' || data.go === 'chat') await show(data.go)
  if (from.id === 'chat' && typeof data.showAway === 'boolean') localStorage.setItem('showAway', String(data.showAway))
  if (typeof data.textSize === 'number') localStorage.setItem('textSize', String(data.textSize))
  if (typeof data.typing === 'boolean') document.body.classList.toggle('typing', data.typing)
  // One of our own pages. Opening it changes nothing: that takes a press in it.
  const own = data.show === 'links' && data.links?.length === 1 && ownPage(String(data.links[0]))
  if (own) location.assign(own)
  else if (data.show === 'links' && Array.isArray(data.links)) linksDialog(data.links.map(String).filter(isWebLink).slice(0, 20))
  if (typeof data.open === 'string' && typeof data.of === 'string' && isWebLink(data.open)) openFor(data.open, data.of)
  if (data.show === 'text' && typeof data.text === 'string') textDialog(data.text)
})
/** @returns {Record<string, unknown>} */
function savedDrafts() {
  try { return JSON.parse(localStorage.getItem('drafts') ?? '{}') } catch { return {} }
}
/** Exactly the address of a small page here, or null. @param {string} url */
function ownPage(url) {
  return url.startsWith(`${location.origin}/`) && /^\/page#(shared-)?\d+$/.test(url.slice(location.origin.length)) ? url : null
}
/** @param {string} url */
function isWebLink(url) {
  try { return /^https?:$/.test(new URL(url).protocol) } catch { return false }
}
/** Copies only when this button is pressed. @param {string} label @param {() => string} text @param {HTMLElement} message */
const copyButton = (label, text, message) => action(label, message, async () => {
  message.textContent = await navigator.clipboard.writeText(text()).then(() => 'Copied.', () => 'This browser did not allow copying. Select the text and copy it yourself.')
}, '')

/** What a terminal shows is not to be trusted, so the whole address is shown before it opens. @param {string[]} links */
function linksDialog(links) {
  if (!links.length || document.querySelector('dialog')) return
  const message = make('p', { role: 'status' })
  openDialog(links.length === 1 ? `Open ${new URL(/** @type {string} */ (links[0])).host}?` : 'Links',
    ...links.map((link) => make('div', { className: 'link' },
      make('p', {}, typed(link)),
      make('div', { className: 'row' },
        guarded(make('a', { className: 'button main', href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open')),
        copyButton('Copy', () => link, message)))),
    message, make('div', { className: 'row' }, closeButton()))
}
/** For a card of a tool. Asked each time, with the whole address. @param {string} url @param {string} tool */
function openFor(url, tool) {
  if (navigator.userActivation?.isActive === false || document.querySelector('dialog')) return
  const message = make('p', { role: 'status' })
  const box = openDialog(`Open ${new URL(url).host}?`, make('p', {}, `The tool ${tool} wants to open this address.`), make('p', {}, typed(url)), message,
    make('div', { className: 'row' }, guarded(make('button', { type: 'button', className: 'main', onclick: () => {
      box.close()
      // A window of its own that knows nothing of this one: what is done there comes back through the tool.
      window.open(url, '_blank', 'popup,noopener,noreferrer,width=440,height=640')
    } }, 'Open')), copyButton('Copy', () => url, message), closeButton()))
}
/** @param {string} text */
function textDialog(text) {
  if (document.querySelector('dialog')) return
  const message = make('p', { role: 'status' })
  const area = make('textarea', { value: text, readOnly: true, rows: 12 })
  area.setAttribute('aria-label', 'Text on the screen')
  openDialog('Copy text', area, message, make('div', { className: 'row' }, copyButton('Copy all', () => text, message), closeButton()))
  area.scrollTop = area.scrollHeight
}

// An iPhone does not make the page smaller for its keyboard, so follow what is visible.
const follow = () => {
  const { height } = /** @type {VisualViewport} */ (window.visualViewport)
  document.documentElement.style.setProperty('--visible', `${height}px`)
  document.body.classList.toggle('short', height < 480)
  if (page.className === 'frame') scrollTo(0, 0)
}
window.visualViewport?.addEventListener('resize', follow)
if (window.visualViewport) follow()

/** @param {number} time */
export const day = (time) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })

/** @param {Me} me */
function devicesScreen(me) {
  const message = messageLine()
  const place = (/** @type {Me['sections'][number]} */ { id, title }) =>
    make('button', { type: 'button', onclick: () => show(id) }, id === (last || me.sections[0]?.id) ? `← ${title}` : title)
  const advanced = me.sections.filter(({ id }) => isAdvanced(me, id))
  page.className = ''
  page.replaceChildren(
    ...(me.sections.length || me.pages !== undefined ? [make('div', { className: 'row places' }, ...me.sections.filter(({ id }) => !isAdvanced(me, id)).map(place),
      ...(me.pages !== undefined ? [make('button', { type: 'button', onclick: () => show('pages') }, 'Pages')] : []),
      ...(me.keys ? [make('button', { type: 'button', onclick: () => show('keys') }, 'Keys')] : []))] : []),
    make('h1', {}, 'Devices'),
    make('p', {}, 'The passkeys that get you in. Add a second one, so that losing a device does not lock you out.'),
    make('ul', { className: 'devices' }, ...me.devices.map((device) => {
      const remove = make('button', { type: 'button', disabled: me.devices.length === 1, onclick: () => removeDialog(me, device) }, 'Remove')
      remove.setAttribute('aria-label', `Remove ${device.name}`)
      return make('li', {},
        make('div', {}, device.name,
          make('div', { className: 'soft' }, `${device.current && !letIn(me) ? 'Signed in with this one. ' : ''}Added ${day(device.createdAt)}.`)),
        remove)
    })),
    ...(me.computers.length ? [
      make('h2', {}, 'Signed in with a phone'),
      make('p', {}, 'These have no passkey of their own.', ...(letIn(me) ? [' You are on one of them. Add a passkey to it to get in without your phone.'] : [])),
      make('ul', { className: 'devices' }, ...me.computers.map((computer) => {
        const end = action('End', message, async () => {
          await ask('devices/computers/end', { id: computer.id })
          await show('devices')
        }, '')
        end.setAttribute('aria-label', `End ${computer.browser}`)
        return make('li', {},
          make('div', {}, computer.browser,
            make('div', { className: 'soft' }, `${computer.current ? 'This is where you are now. ' : ''}Let in with ${computer.by} on ${day(computer.startedAt)}${computer.address ? `, from ${computer.address}` : ''}.`)),
          end)
      })),
    ] : []),
    message,
    make('div', { className: 'row' },
      make('button', { type: 'button', className: 'main', onclick: () => addDialog(me) }, 'Add a device'),
      action('Sign out', message, async () => {
        await ask('logout', {})
        localStorage.removeItem('key')
        localStorage.removeItem('drafts')
        last = ''
        sessionStorage.removeItem('last')
        await show()
      }, '')),
    ...(advanced.length ? [make('details', { className: 'advanced', open: advanced.some(({ id }) => id === last) }, make('summary', {}, 'Advanced'),
      make('p', {}, 'The terminal shows Claude Code itself, as it is on the machine. You rarely need it: when you do, home base says why and brings you there.'),
      make('div', { className: 'row' }, ...advanced.map(place)))] : []),
    ...(me.address ? [make('p', { className: 'soft hint' }, `Home base sees you at the address ${me.address}.`)] : []),
    ...(me.hint ? [make('p', { className: 'soft hint' }, me.hint)] : []))
}

/** @param {string} title @param {...(Node | string)} children @returns {HTMLDialogElement} */
export function openDialog(title, ...children) {
  const dialog = make('dialog', {}, make('h1', {}, title), ...children)
  dialog.onclose = () => dialog.remove()
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}
const closeButton = () => cancelButton('Close')
const cancelButton = (label = 'Cancel') => make('button', {
  type: 'button', onclick: (/** @type {any} */ event) => event.target.closest('dialog').close(),
}, label)

/** Away from localhost there is a way for a phone that needs no Bluetooth: it opens a link. */
let canLink = false
/** Drawn here and not by the server, which anyone could keep busy with it. @param {string} text @param {string} title */
async function qrImage(text, title) {
  const { encode } = /** @type {typeof import('uqr')} */ (await import(new URL('qr.js', import.meta.url).href))
  const { data, size } = encode(text, { ecc: 'M', border: 4 })
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => dark ? [`M${x} ${y}h1v1h-1z`] : [])).join('')
  const make = (/** @type {string} */ tag, /** @type {Record<string, string>} */ attributes) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    return element
  }
  const drawing = make('svg', { viewBox: `0 0 ${size} ${size}`, class: 'qr', role: 'img', 'aria-label': title, 'shape-rendering': 'crispEdges' })
  drawing.append(make('rect', { width: String(size), height: String(size), fill: '#fff' }), make('path', { d: path, fill: '#000' }))
  return drawing
}
/** @param {Me} me */
function addDialog(me) {
  if (!canLink) return addHere(me)
  const choices = [
    make('button', { type: 'button', onclick: () => { dialog.close(); addElsewhere(me) } }, 'Another phone or computer'),
    make('button', { type: 'button', onclick: () => { dialog.close(); addHere(me) } }, 'This one, or a security key'),
  ]
  // One that a phone let in has no passkey yet.
  if (letIn(me)) choices.reverse()
  choices[0].className = 'main'
  const dialog = openDialog('Add a device', make('p', {}, 'Which device?'), make('div', { className: 'choices' }, ...choices, cancelButton()))
}
/** @param {Me} me */
function addElsewhere(me) {
  const steps = make('div', {})
  confirmStep(me, steps, 'Confirm', { change: 'link', path: 'devices/link' }, async ({ link, minutes }) => {
    const drawing = await qrImage(link, 'QR code with the link')
    const copied = make('p', { role: 'status' })
    steps.replaceChildren(
      make('p', {}, `Scan this with the camera of the other device, and set up its passkey there. It works once, for ${minutes} minutes. Show it to nobody else: it gives entry to your home base.`),
      drawing, copied,
      make('div', { className: 'row' }, copyButton('Copy the link', () => link, copied), closeButton()))
    const known = new Set(me.devices.map(({ id }) => id))
    const watch = setInterval(async () => {
      const now = await ask('me').catch(() => null)
      const added = now?.devices.find((/** @type {Device} */ { id }) => !known.has(id))
      if (!added || !dialog.open) return
      dialog.close()
      await show('devices')
      openDialog('Device added', make('p', {}, `${added.name} now has a passkey. Is that not yours? Then remove it right away.`), make('div', { className: 'row' }, closeButton()))
    }, 2000)
    dialog.addEventListener('close', () => {
      clearInterval(watch)
      // Not needed any more, so it should not work any more either.
      ask('devices/link/drop', {}).catch(() => {})
    })
  }, make('p', {}, 'First confirm that it is you, with a passkey you already have.'))
  const dialog = openDialog('Add another device', steps)
}
/** On the other device: the link was opened. @param {string} link */
function joinScreen(link) {
  const message = messageLine()
  const { input, label } = nameField(deviceName())
  startScreen(
    make('h1', {}, 'Add this device'),
    make('p', {}, 'Set up a passkey on this device: your fingerprint, face or device PIN. From then on it gets you in here.'),
    label, message,
    passkeyButtons('Set up my passkey', message, async (phone) => {
      const passkey = await createPasskey(await ask('devices/join/options', { link }), phone)
      await signIn('devices/join', { link, passkey, name: input.value })
      history.replaceState(null, '', '/')
      await show()
    }))
}
function movedScreen() {
  startScreen(
    make('h1', {}, 'New address'),
    make('p', {}, 'This home base has another address now. The passkeys that were made for the old one do not work here.'),
    make('p', {}, 'On the server, run ', typed('./home-base reset'), ' for a link to make a new passkey. Nothing else is deleted.'))
}

/** @param {Me} me */
function addHere(me) {
  const none = letIn(me)
  const steps = make('div', {})
  confirmStep(me, steps, 'Confirm', { change: 'add', path: 'devices/add' }, (optionsJSON) => {
    // A second press, because browsers want one for each passkey step.
    const { input, label } = nameField(none ? deviceName() : '')
    const second = messageLine()
    steps.replaceChildren(
      make('p', {}, none ? 'Confirmed. Now set up a passkey on this computer: your fingerprint, face or device PIN, or a security key.' : 'Now set up the new passkey. For another device, choose the option with the QR code, or a security key.'),
      label, second,
      passkeyButtons('Set up', second, async (phone) => {
        const passkey = await createPasskey(optionsJSON, phone)
        const { key } = await ask('devices/add', { passkey, name: input.value })
        if (key) localStorage.setItem('key', key)
        dialog.close()
        await show('devices')
      }, cancelButton()))
    input.focus()
  }, make('p', {}, 'First confirm that it is you, with a passkey you already have.'))
  const dialog = openDialog('Add a device', steps)
}

/** @param {Me} me @param {Device} device */
function removeDialog(me, device) {
  const steps = make('div', {})
  confirmStep(me, steps, 'Confirm and remove', { change: 'remove', id: device.id, path: 'devices/remove' }, async ({ warning }) => {
    dialog.close()
    await show('devices')
    if (warning) openDialog('Removed, but one thing is left', make('p', {}, warning), make('div', { className: 'row' }, closeButton()))
  }, make('p', {}, `It can no longer get in, and is signed out right away, also on computers it let in. ${device.current ? 'You are signed in with this one, so you will be signed out here too. ' : ''}Confirm with a passkey.`))
  const dialog = openDialog(`Remove ${device.name}?`, steps)
}

/** Stays away once it was closed, until there is something else to tell; but as long as something else has to be used, it leads there. @param {string} words @param {{ id: string, title: string }} [instead] What can be used meanwhile. */
function tellNotice(words, instead) {
  const line = byId('notice')
  line.hidden = !words || (!instead && localStorage.getItem('noticed') === words)
  line.replaceChildren(words, ...(instead ? [make('button', { type: 'button', className: 'main', onclick: () => show(instead.id) }, `Open the ${instead.title.toLowerCase()}`)]
    : [make('button', { type: 'button', onclick: () => { localStorage.setItem('noticed', words); line.hidden = true } }, 'Close')]))
}

/** @param {string} [open] The section to show, when signed in. @param {{ name: string, about: string }} [wanted] The key that Claude asks for. @returns {Promise<void>} */
export async function show(open, wanted) {
  document.querySelector('dialog')?.close()
  try {
    // One question for who is signed in, because each is a wait on a phone.
    const me = localStorage.getItem('key') ? await ask('me').catch((error) => { if (error.status === 401) return null; throw error }) : null
    const [{ empty, localOnly, moved }] = await Promise.all([me ?? ask('state'), bluetoothKnown])
    byId('local-only').hidden = !localOnly
    canLink = !localOnly
    if (!browserSupportsWebAuthn()) return startScreen(make('h1', {}, 'Home base'), 'This browser does not support passkeys.')
    const hash = new URLSearchParams(location.hash.slice(1))
    const link = hash.get('setup')
    if (empty) return link ? setupScreen(link) : emptyScreen()
    // At an own address the server only says whether this one link works.
    if (link && canLink && (await ask('setup/check', { link })).works) return setupScreen(link)
    tellNotice(me?.notice ?? '', (open ?? last) === me?.instead ? undefined : me?.sections.find((/** @type {Me['sections'][number]} */ { id }) => id === me.instead))
    const allow = hash.get('allow')
    if (allow && canLink && !moved) return await allowScreen(allow, Boolean(me))
    if (me) {
      // A place here that an address names, such as from a page. It can say where to, and nothing else.
      const to = hash.get('show')
      if (to) history.replaceState(null, '', '/')
      return await home(me, open ?? to ?? undefined, wanted)
    }
    if (moved) return movedScreen()
    const add = hash.get('add')
    if (add && canLink) return joinScreen(add)
    if (link) return canLink ? deadLinkScreen() : usedLinkScreen()
    return loginScreen()
  } catch (error) {
    startScreen(make('h1', {}, 'Home base'), make('p', { className: 'message' }, explain(error)),
      make('button', { type: 'button', onclick: () => show(open) }, 'Try again'))
  }
}

// Pasting the link into a tab that already shows this page does not reload it.
addEventListener('hashchange', () => show())
show()
