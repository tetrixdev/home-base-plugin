// The owner at a real browser, through the real web server, window and helper; the chat is a small stand-in around the real panel and MCP server.
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
const { chromium } = createRequire(`${process.env.NODE_MODULES}/x.js`)('playwright-core')

let passed = 0, failed = 0
const ok = (what, good) => { good ? passed++ : failed++; console.log(good ? 'PASS ' : 'FAIL ', what) }
const SHOTS = process.env.SHOTS
const shoot = (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
const APPROVE = 'https://approve.home.example.org', HOME = 'https://home.example.org'

const libraries = join(homedir(), '.cache/home-base-test-libs/usr/lib/x86_64-linux-gnu')
const chrome = await chromium.launch({
  args: ['--no-sandbox', '--ignore-certificate-errors', '--host-resolver-rules=MAP *.example.org 127.0.0.1'],
  env: { ...process.env, ...(existsSync(libraries) && { LD_LIBRARY_PATH: libraries }) },
})
const context = await chrome.newContext({ viewport: { width: 420, height: 760 } })
context.setDefaultTimeout(8000)
const problems = []
async function watch(page) {
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => { if (/Security Policy|Refused to/.test(m.text())) problems.push(m.text()) })
  const devtools = await context.newCDPSession(page)
  await devtools.send('WebAuthn.enable')
  const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  return { devtools, authenticatorId }
}
const press = (page, name) => page.getByRole('button', { name, exact: true }).click()

// --- the two passkeys, which belong to home base ---
/** One as home base has it, and as a device has it. */
function passkey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), id = randomBytes(16)
  const { x, y } = publicKey.export({ format: 'jwk' })
  const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(y, 'base64url')])
  return {
    public: { id: id.toString('base64url'), key: cose.toString('base64url') },
    credential: { credentialId: id.toString('base64'), isResidentCredential: true, rpId: 'home.example.org', userHandle: randomBytes(16).toString('base64'), privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') },
  }
}
const phone = passkey(), laptop = passkey()
writeFileSync('/run/keys', JSON.stringify([phone.public, laptop.public]))
// Its counter only goes up, as in one real device.
let count = 100
const hold = async ({ devtools, authenticatorId }, { credential } = phone) => {
  await devtools.send('WebAuthn.clearCredentials', { authenticatorId })
  await devtools.send('WebAuthn.addCredential', { authenticatorId, credential: { ...credential, signCount: count += 100 } })
}
const page = await context.newPage()
const device = await watch(page)
/** `sudo hbc link` in a real terminal, with the window open on the device beside it. */
async function letIn(which, answer) {
  const terminal = spawn('script', ['-qec', 'hbc link', '/dev/null'])
  let said = ''
  terminal.stdout.on('data', (data) => { said += data })
  const sees = async (words) => { for (let i = 0; !words.test(said); i++) { if (i > 100) throw new Error(said); await new Promise((r) => setTimeout(r, 50)) } return words.exec(said) }
  const [link] = await sees(/https:\S+#setup=[\w-]{43}/)
  await hold(device, which)
  await page.goto('about:blank')
  await page.goto(link)
  await press(page, 'Use my passkey')
  await page.getByText('go back to the terminal').waitFor()
  await shoot(page, '1-passkey')
  const [question] = await sees(/A passkey was used at .*Was that you[^?]*\?/)
  terminal.stdin.write(`${answer}\n`)
  await new Promise((r) => terminal.on('close', r))
  return { question, said }
}
const kept = () => { try { return JSON.parse(readFileSync('/var/lib/home-base-containers/state.json', 'utf8')).keys.length } catch { return 0 } }
const doubted = await letIn(phone, 'no')
ok('the terminal says from where a passkey was used, and after a no it is not let in', doubted.question.includes('from 127.0.0.1') && doubted.said.includes('not let in') && kept() === 0)
ok('after a yes it is, and one more is asked for', (await letIn(phone, 'yes')).said.includes('One more is needed') && kept() === 1)
ok('and the second', !(await letIn(laptop, 'yes')).said.includes('One more') && kept() === 2)
ok('without a terminal nothing is removed or taken away', (await Promise.all([['remove', 'Anna'], ['purge', 'Anna'], ['uninstall']].map((what) => promisify(execFile)('hbc', what).then(() => false, ({ stderr }) => stderr.includes('in your own terminal'))))).every(Boolean))
ok('without a terminal there is no link to see', await promisify(execFile)('hbc', ['link']).then(() => false, ({ stderr, stdout }) => stderr.includes('in your own terminal') && !stdout))
ok('no cookie at all', (await context.cookies()).length === 0)

// --- a chat with the panel in a frame ---
const mcp = spawn('/usr/local/bin/hbc-mcp'), waiting = new Map()
createInterface(mcp.stdout).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id) })
let last = 0
const rpc = (method, params = {}) => new Promise((yes) => { const id = ++last; waiting.set(id, yes); mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`) })
await rpc('initialize', { protocolVersion: '2025-11-25' })
const tool = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result
const html = (await rpc('resources/read', { uri: 'ui://hbc/panel' })).result.contents[0].text
const opened = []
createServer((_, res) => res.setHeader('Content-Type', 'text/html').end('<!doctype html><body><iframe sandbox="allow-scripts" style="width:100%;height:600px;border:0"></iframe>')).listen(9000, '127.0.0.1')
const chat = await context.newPage()
await chat.exposeFunction('tool', tool)
await chat.exposeFunction('opened', (url) => opened.push(url))
await chat.goto('http://127.0.0.1:9000/')
const showPanel = (result) => chat.evaluate(([html, result]) => {
  const old = document.querySelector('iframe'), frame = old.cloneNode()
  window.onmessage = async ({ source, data }) => {
    if (source !== frame.contentWindow) return
    const answer = (result) => frame.contentWindow.postMessage({ jsonrpc: '2.0', id: data.id, result }, '*')
    if (data.method === 'ui/initialize') answer({ protocolVersion: '2026-01-26', hostContext: { theme: 'light' } })
    if (data.method === 'ui/notifications/initialized') frame.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result }, '*')
    if (data.method === 'tools/call') answer(await window.tool(data.params.name, data.params.arguments))
    if (data.method === 'ui/open-link') { window.opened(data.params.url); window.open(data.params.url, 'hbc', 'popup,width=440,height=640,noopener'); answer({}) }
  }
  frame.srcdoc = html
  old.replaceWith(frame)
}, [html, result])
const panel = chat.frameLocator('iframe')

const asked = await tool('add_person', { name: 'Zoë' })
ok('Claude\'s words say where to approve', asked.content[0].text.includes(asked.structuredContent.url) && asked.structuredContent.status === 'waiting')
await showPanel(asked)
await panel.getByText('Add “Zoë”').waitFor()
await shoot(chat, '3-card')
ok('nothing opens by itself', opened.length === 0)

let held
/** Presses in the card, and gives the window that opens, on a device with the passkey. */
async function pressInPanel(name) {
  const [window_] = await Promise.all([context.waitForEvent('page'), panel.getByRole('button', { name, exact: true }).click()])
  await hold(held = await watch(window_))
  return window_
}
const first = await pressInPanel('Look and approve')
await first.getByText('“Zoë”').waitFor()
await shoot(first, '4-approve')
const go = first.getByRole('button', { name: 'Yes, add' })
ok('it says what for, and asks for no passkey by itself', await go.isDisabled() && (await first.locator('dl').innerText()).includes('Name asked for by Claude'))
await first.waitForTimeout(1500)
ok('also not after a while', (await tool('request_status', { number: asked.structuredContent.number })).structuredContent.status === 'waiting' && await go.isEnabled())
await first.evaluate(() => document.querySelector('.go').click())
await first.waitForTimeout(500)
ok('a press that no person made does nothing', (await tool('request_status', { number: asked.structuredContent.number })).structuredContent.status === 'waiting')
await first.setViewportSize({ width: 200, height: 200 })
await first.waitForTimeout(1500)
ok('nor does the button work in a window too small to read', await go.isDisabled())
for (const height of [640, 300]) {
  await first.setViewportSize({ width: 360, height })
  ok(`it fits a phone of 360x${height}: no sideways scrolling, and the button in sight`, await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.go').getBoundingClientRect().bottom <= innerHeight && document.querySelector('.go').getBoundingClientRect().height >= 44))
  await shoot(first, `4-approve-${height}`)
}
await first.setViewportSize({ width: 440, height: 640 })
const closed = first.waitForEvent('close', { timeout: 8000 }).then(() => true, () => false)
await go.click()
ok('one press: the device asks, it is done, and the window closes itself', await closed)
await panel.getByText('The container is being made').waitFor()
await shoot(chat, '5-making')
ok('the card sees it by itself', true)
ok('and Claude cannot ask for it twice', (await tool('add_person', { name: 'zoë' })).isError === true)

// --- made: its address, and the first link ---
let person
for (let i = 0; i < 100; i++) { person = (await tool('people')).structuredContent.people[0]; if (person.state === 'running') break; await new Promise((r) => setTimeout(r, 200)) }
ok('it is made', person.state === 'running')
if (person.state !== 'running') process.exit(console.log(person) ?? 1)
const good = `${person.address}/#setup=${'k'.repeat(43)}`
writeFileSync('/run/says', `Open this link:\n\n  ${good}\n`)
await showPanel(await tool('people'))
await panel.getByRole('button', { name: 'First link' }).click()
const link = await pressInPanel('Show the link')
await link.getByText('Show the first link?').waitFor()
ok('the first link is not shown before the passkey', !(await link.locator('main').innerText()).includes('#setup='))
await press(link, 'Show the link')
await link.getByText(good).waitFor()
ok('the first link, with a QR code that shows', await link.locator('.qr').evaluate(async (i) => { await i.decode(); return i.naturalWidth > 50 }))
await shoot(link, '6-link')
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APPROVE })
await press(link, 'Copy the link')
await link.getByText('Copied').waitFor()
ok('copied', (await link.evaluate(() => navigator.clipboard.readText())) === good)
await Promise.all([link.waitForEvent('close'), press(link, 'Done')])
const claudes = JSON.stringify([await tool('people'), await tool('request_status', { number: asked.structuredContent.number }), await tool('first_link', { id: person.id })])
ok('nothing that Claude can ask holds the link', !claudes.includes('#setup=') && !readFileSync('/run/log', 'utf8').includes('#setup='))

const curl = async (...a) => (await promisify(execFile)('curl', ['-sk', '-m', '5', ...a])).stdout
const at = (host) => ['--resolve', `${host}:443:127.0.0.1`]
const host = person.address.slice(8)
const seen = JSON.parse(await curl(...at(host), '-H', 'X-Real-IP: 6.6.6.6', person.address))
// Many times: two web servers next to each other once answered in turn.
async function visits() {
  let good = 0
  for (let i = 0; i < 20; i++) good += await curl(...at(host), `${person.address}/api/state`).then((said) => JSON.parse(said).host === host, () => false)
  return good
}
ok('each time', await visits() === 20)
ok('visitors get to this person\'s interface, with their own address and the right Host', seen.host === host && seen['x-real-ip'] === '127.0.0.1')

// --- what strangers can do ---
const post = async (what, { origin = APPROVE, type = 'application/json', body = '{}', extra = [] } = {}) =>
  JSON.parse((await curl(...at('approve.home.example.org'), '-w', '%{http_code}', '-H', `Origin: ${origin}`, '-H', `Content-Type: ${type}`, '-d', body, ...extra, `${APPROVE}/api/${what}`)).replace(/(\d{3})$/, ' $1').replace(/^(.*) (\d{3})$/s, (_, b, c) => `[${b || 'null'},${c}]`))
for (const what of ['list', 'request', 'request-status', 'restart', 'forget', 'invite', 'create', 'remove', 'link', 'link-used', 'accept', 'max', 'purge', '../x']) ok(`never from outside: ${what}`, (await post(what))[1] === 404)
ok('not from home base\'s own page, a person\'s page, nor another kind of form', (await post('ask', { origin: HOME }))[1] === 400 && (await post('ask', { origin: person.address }))[1] === 400 && (await post('ask', { type: 'text/plain' }))[1] === 400 && (await post('ask', { body: '{"do":"purge"}' }))[1] === 400 && (await post('join', { body: '{"address":"1.1.1.1"}' }))[1] === 400)
ok('no other name gets the page', !(await curl(...at('approve.home.example.org'), '-H', 'Host: evil.example.org', `${APPROVE}/`)) && (await promisify(execFile)('curl', ['-s', '--unix-socket', '/run/hbc/web/web.sock', 'http://evil.example.org/'])).stdout.includes('nothing here'))
const headers = (await curl('-I', '-X', 'GET', ...at('approve.home.example.org'), `${APPROVE}/`)).toLowerCase()
ok('cannot be put in a frame, and says so', headers.includes("frame-ancestors 'none'") && headers.includes('no-store'))

// --- remove, from the card, and the other passkey ---
const asks = async (name, button, words) => {
  await showPanel(await tool('people'))
  await panel.getByRole('button', { name: button, exact: true }).click()
  const window_ = await pressInPanel('Look and approve')
  await window_.getByText(words).waitFor()
  return window_
}
const until = async (state) => { for (let i = 0; i < 50; i++) { if ((await tool('people')).structuredContent.people[0].state === state) return true; await new Promise((r) => setTimeout(r, 100)) } return false }
const removing = await asks('Zoë', 'Remove', 'Remove this person?')
ok('it shows which container, as the helper knows it', (await removing.locator('dl').innerText()).includes(person.id))
await shoot(removing, '7-remove')
await Promise.all([removing.waitForEvent('close'), press(removing, 'Yes, remove')])
ok('removed with the passkey', await until('removed'))
await showPanel(await tool('people'))
await panel.getByText('gone for good on').waitFor()
await shoot(chat, '8-removed')
ok('the card shows until when it can be put back', true)
ok('its address is closed', await visits() === 0)
const back = await asks('Zoë', 'Put back', 'Put this person back?')
await Promise.all([back.waitForEvent('close'), press(back, 'Yes, put back')])
ok('put back', await until('running'))
for (let i = 0; i < 20 && !await visits(); i++);
ok('and its address is open again', await visits() === 20)

// --- a passkey that is not given, or one that does not count: no harm ---
const removals = async () => (await tool('people')).structuredContent.requests.filter(({ action }) => action === 'remove').length
const again = await asks('Zoë', 'Remove', 'Remove this person?')
await held.devtools.send('WebAuthn.setUserVerified', { authenticatorId: held.authenticatorId, isUserVerified: false })
await press(again, 'Yes, remove')
await again.locator('.wrong').filter({ hasText: /\S/ }).waitFor()
await shoot(again, '9-not-given')
ok('without a fingerprint, face or PIN nothing happens, and it can be tried again', await until('running') && (await removals()) === 1)
await press(again, 'No, drop it')
ok('dropped', (await removals()) === 0 && await until('running'))
if (!again.isClosed()) await again.waitForEvent('close').catch(() => {})

// --- Claude's request on the list, in the panel, and an old one ---
const old = await tool('remove_person', { id: person.id })
await showPanel(await tool('people'))
await panel.getByText('Waits for you: remove “Zoë”').waitFor()
await shoot(chat, '9-panel-list')
ok('the panel lists what waits', true)
await page.goto('about:blank')
await page.goto(`${APPROVE}/#request=AAAAAAAAAAAA`)
await page.getByText('Nothing to approve').waitFor()
ok('an unknown request says so', old.structuredContent.status === 'waiting')
let limited = 0
for (let i = 0; i < 45; i++) limited += (await post('ask'))[1] === 429
ok('40 tries in a minute, then wait', limited > 0)
ok('no errors in any page', problems.length === 0)
if (problems.length) console.log(problems)
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
