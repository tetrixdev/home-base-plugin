// The small window: one approval, or which passkey may approve. Everything is put in as text, never as HTML.
const main = document.getElementById('main')
const $ = (what) => main.querySelector(what)

// The device shows the same name here as for signing in to home base. So it only asks after a press on a button that says
// what for, and that button works when this window was in view for a moment and is large enough to read: a window put
// under the mouse between two clicks gets nothing. Were there a passkey for approving only, then it could ask at once.
const IN_VIEW_MS = 1000, WIDTH = 280, HEIGHT = 300

class Refused extends Error {}
async function api(what, given = {}) {
  let answer
  try {
    answer = await fetch(`/api/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(given) })
  } catch {
    throw new Refused('No connection. Please try again.')
  }
  const said = await answer.json().catch(() => ({ refused: 'The helper is not running now. Please try again in a minute.' }))
  if (said.refused) throw new Refused(said.refused)
  return said.ok
}

function show(template, title, text = '') {
  main.replaceChildren(document.getElementById(template).content.cloneNode(true))
  $('h1').textContent = title
  $('.text').textContent = text
}
const say = (error) => {
  if (!(error instanceof Refused)) console.error(error)
  $('.wrong').textContent = error instanceof Refused ? error.message : 'That did not work. Please try again.'
}
/** One press at a time; what goes wrong is said on the page. */
const press = (button, work) => {
  button.hidden = false
  button.onclick = async (event) => {
    if (!event.isTrusted) return
    button.disabled = true
    $('.wrong').textContent = ''
    try { await work() } catch (error) { say(error) } finally { button.disabled = false }
  }
}
/** Works only while the window has been in view, without a break, for a moment. */
function pressWhenSeen(button, work) {
  let since = null, busy = false
  const seen = () => document.visibilityState === 'visible' && document.hasFocus() && innerWidth >= WIDTH && innerHeight >= HEIGHT
  const long = () => since !== null && performance.now() - since >= IN_VIEW_MS
  const look = () => {
    if (!button.isConnected) return
    since = seen() ? since ?? performance.now() : null
    button.disabled = busy || !long()
    setTimeout(look, 100)
  }
  for (const event of ['blur', 'resize']) addEventListener(event, () => { since = null; button.disabled = true })
  button.hidden = false
  button.onclick = async (event) => {
    if (!event.isTrusted || busy || !seen() || !long()) return
    busy = button.disabled = true
    $('.wrong').textContent = ''
    try { await work() } catch (error) { say(error) } finally { busy = false }
  }
  look()
}

async function passkey(options) {
  try {
    return (await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey) })).toJSON()
  } catch {
    throw new Refused('Your device did not give a passkey.')
  }
}

const WORDS = {
  create: ['Add a person?', 'This makes a closed-off container of their own on your server, with internet access.', 'Yes, add'],
  remove: ['Remove this person?', 'Their container stops now, and their address closes. For 7 days you can put it back. After that everything in it is gone.', 'Yes, remove'],
  'put-back': ['Put this person back?', 'Their container starts again, with everything that was in it.', 'Yes, put back'],
  invite: ['Show the first link?', 'Whoever opens that link first gets this person\'s workspace. A link shown earlier stops working.', 'Show the link'],
  share: ['Let into the shared data?', 'This person, and also their Claude, can then read, change and delete everything in it. What they delete can be brought back for 90 days.', 'Yes, let in'],
  unshare: ['Shut out of the shared data?', 'Their access ends at once. What they wrote stays, and what they copied they keep.', 'Yes, shut out'],
}
const date = (seconds) => new Date(seconds * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

async function approval(number) {
  show('t-message', 'One moment …')
  let asked
  try { asked = await api('ask', { number }) } catch (error) { return ended('Nothing to approve', error.message) }
  const [title, text, yes] = WORDS[asked.action]
  show('t-request', title, text)
  const facts = asked.action === 'create' ? [['Name asked for by Claude', `“${asked.label}”`]]
    : [['Name', `“${asked.label}”`], ['Container', asked.id], ['Made', date(asked.created)]]
  $('dl').append(...facts.flatMap(([name, value]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd')
    dt.textContent = name; dd.textContent = value
    return [dt, dd]
  }))
  $('.go').textContent = yes
  if (asked.rights) $('.text').textContent += ' Good to know: Claude can go around this on your server (sudo hbc list says how), so approving here only guards against mistakes.'
  pressWhenSeen($('.go'), async () => {
    const answer = await passkey((await api('ask', { number })).options)
    $('.text').textContent = 'One moment …'
    const done = await api('approve', { number, answer })
    if (done.link) return firstLink(done)
    ended('Done', done.action === 'create' ? 'The container is being made. This takes about 5 to 10 minutes; the chat shows when it is ready.' : 'It is done.', true)
  })
  press($('.no'), async () => { await api('decline', { number }); ended('Dropped', 'Nothing was changed.', true) })
}

/** It closes itself; where a browser does not allow that, say where to go. */
function ended(title, text, close = false) {
  show('t-message', title, text)
  const back = () => { $('.text').textContent = `${text} You can go back to your chat.` }
  if (close) setTimeout(() => { window.close(); setTimeout(back, 300) }, 900)
  else back()
}

function firstLink({ label, link, qr, minutes }) {
  show('t-link', `The link for “${label}”`, `Only for them: whoever opens it first gets this workspace. It works once, for ${minutes} minutes. Ask afterwards if it was really them.`)
  $('.link').textContent = link
  $('.qr').src = `data:image/svg+xml;base64,${btoa(qr)}`
  press($('.copy'), async () => {
    try { await navigator.clipboard.writeText(link); $('.copy').textContent = 'Copied' } catch { getSelection().selectAllChildren($('.link')); throw new Refused('Copying is not allowed here. The link is selected: copy it by hand.') }
  })
  press($('.done'), async () => ended('Done', '', true))
}

function mayApprove(link) {
  show('t-message', 'Let this passkey approve', 'From now on it can approve what Claude asks on this server, such as adding a person. Use the passkey you have for home base.')
  $('.go').textContent = 'Use my passkey'
  pressWhenSeen($('.go'), async () => {
    const { options } = await api('join-ask', { link })
    await api('join', { link, answer: await passkey(options) })
    history.replaceState(null, '', '/')
    show('t-message', 'Almost done', 'Now go back to the terminal and answer the question there. Until then this passkey approves nothing.')
  })
}

function start() {
  if (!window.PublicKeyCredential?.parseRequestOptionsFromJSON) return show('t-message', 'This browser is too old', 'It does not know passkeys well enough. Please use a newer one.')
  const [, what, value] = location.hash.match(/^#(setup|request)=([A-Za-z0-9_-]+)$/) ?? []
  if (what === 'setup') return mayApprove(value)
  if (what === 'request') return approval(value).catch(say)
  show('t-message', 'Nothing to approve', 'This page is only for approving what your Claude asks. Ask it, and press the button there.')
}
addEventListener('hashchange', start)
start()
