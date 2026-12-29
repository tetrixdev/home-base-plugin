import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Browser, setUpHome, SoftPasskey, start, type Lies } from './helpers.ts'

/** Each is a passkey answer that is right except for one thing. */
const lies = (port: number): Record<string, Lies> => ({
  'another port on this computer': { origin: `http://localhost:${port + 1}` },
  'no port': { origin: 'http://localhost' },
  'https instead of http': { origin: `https://localhost:${port}` },
  'the numeric address': { origin: `http://127.0.0.1:${port}` },
  'another website': { origin: 'https://example.org' },
  'a passkey for another name': { rpId: 'example.org' },
  'no fingerprint, face or PIN asked': { verified: false },
  'a question we never asked': { challenge: 'AAAA' },
  'the wrong kind of answer': { type: 'webauthn.other' },
})

test('signing in refuses an answer that is wrong in one way', async (t) => {
  const { home, laptop } = await setUpHome(t)
  const browser = new Browser(home)
  for (const [what, lie] of Object.entries(lies(browser.port))) {
    const options = await browser.post('/api/login/options')
    const answer = await browser.post('/api/login', { passkey: laptop.use(options.body, home.site.origin, lie) })
    assert.ok(answer.status === 400 || answer.status === 403, `${what}: ${answer.status}`)
    assert.equal(browser.cookie, '', what)
  }
  assert.equal((await browser.signIn(laptop)).status, 200, 'and accepts the honest one')
})

test('setting up refuses the same, and the link keeps working', async (t) => {
  const home = await start(t)
  const browser = new Browser(home)
  const link = home.newLink()
  for (const [what, lie] of Object.entries(lies(browser.port))) {
    const options = await browser.post('/api/setup/options', { link })
    const answer = await browser.post('/api/setup', { link, passkey: new SoftPasskey().create(options.body, home.site.origin, lie) })
    assert.equal(answer.status, 400, what)
  }
  assert.equal(home.store.passkeys(home.owner.id).length, 0)
  assert.equal((await browser.setUp(link, new SoftPasskey())).status, 200)
})

test('nonsense instead of a passkey answer is refused quietly', async (t) => {
  const { browser } = await setUpHome(t)
  for (const passkey of [undefined, null, 1, 'x', [], {}, { id: 1 }, { response: { clientDataJSON: '!!' } }])
    assert.equal((await browser.post('/api/login', { passkey })).status, 400)
})
