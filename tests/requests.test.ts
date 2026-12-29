import assert from 'node:assert/strict'
import { request } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../src/app.ts'
import { asListener, localhostPort, open } from '../src/listen.ts'
import { Browser, send, setUpHome, start, frameOf } from './helpers.ts'

test('only our own name in the Host header gets an answer', async (t) => {
  const { browser } = await setUpHome(t)
  const { port } = browser
  const frame = await frameOf(browser, 'terminal')
  for (const Host of ['evil.example', `evil.example:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, 'localhost',
    `localhost:${port + 1}`, `LOCALHOST:${port}`, `localhost.:${port}`]) {
    for (const path of ['/', '/api/state', '/api/me', frame])
      assert.equal((await browser.get(path, { Host })).status, 421, `${Host}${path}`)
  }
  assert.equal((await browser.get('/')).status, 200)
})

test('changes from another website are refused, also from another port on this computer', async (t) => {
  const { browser } = await setUpHome(t)
  const { port } = browser
  const { site } = browser.home
  for (const Origin of ['https://evil.example', `http://localhost:${port + 1}`, 'http://localhost', 'null', '', `http://127.0.0.1:${port}`])
    assert.equal((await browser.post('/api/logout', {}, { Origin })).status, 403, Origin)
  const { Origin: _, ...without } = browser.headers({ Origin: '', 'Content-Type': 'application/json' })
  assert.equal((await send(port, 'POST', '/api/logout', without, '{}')).status, 403, 'no Origin')
  for (const from of ['cross-site', 'same-site', 'none'])
    assert.equal((await browser.post('/api/logout', {}, { 'Sec-Fetch-Site': from })).status, 403, from)
  for (const type of ['text/plain', 'application/x-www-form-urlencoded'])
    assert.equal((await browser.post('/api/logout', {}, { 'Content-Type': type })).status, 415)
  assert.equal((await browser.get('/api/me')).status, 200, 'still signed in')
  assert.equal((await browser.post('/api/logout', {}, { Origin: site.origin, 'Sec-Fetch-Site': 'same-origin' })).status, 200)
})

test('headers that name a person or another address are never believed', async (t) => {
  const { home, browser } = await setUpHome(t)
  const stranger = new Browser(home)
  const claims = {
    'Tailscale-User-Login': 'owner@example.org', 'Tailscale-User-Name': 'Owner', 'X-Forwarded-User': 'Owner',
    'X-Remote-User': 'Owner', 'Remote-User': 'Owner', 'X-Webauth-User': 'Owner', 'X-Forwarded-For': '127.0.0.1',
    'X-Forwarded-Email': 'owner@example.org', Authorization: 'Bearer owner',
  }
  assert.equal((await stranger.get('/api/me', claims)).status, 401)
  assert.equal((await stranger.post('/api/sections/terminal/ticket', {}, claims)).status, 401)
  const evil = { 'X-Forwarded-Host': home.site.host, Forwarded: `host=${home.site.host}` }
  assert.equal((await browser.get('/', { ...evil, Host: 'evil.example' })).status, 421)
})

test('everything except the first screen and its files needs a session', async (t) => {
  const { home } = await setUpHome(t)
  const stranger = new Browser(home)
  assert.equal((await stranger.get('/api/me')).status, 401)
  for (const path of ['logout', 'devices/add/confirm', 'devices/add/options', 'devices/add', 'devices/remove/confirm',
    'devices/remove', 'sections/terminal/ticket'])
    assert.equal((await stranger.post(`/api/${path}`)).status, 401, path)
  assert.deepEqual(Object.keys((await stranger.get('/api/state')).body), ['localOnly', 'empty'])
})

test('odd requests get a short refusal and do not stop the server', async (t) => {
  const { browser } = await setUpHome(t)
  const { port } = browser
  const json = browser.headers({ Origin: browser.home.site.origin, 'Content-Type': 'application/json' })
  assert.equal((await send(port, 'POST', '/api/login', json, 'x'.repeat(70_000))).status, 413)
  for (const body of ['', '{', 'null', '[]', '1'])
    assert.equal((await send(port, 'POST', '/api/login', json, body)).status, 400)
  for (const method of ['PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH'])
    assert.equal((await send(port, method, '/api/me', browser.headers())).status, 405)
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/src/app.ts', '/api/link', '/api/reset', `http://evil.example/api/me`])
    assert.equal((await browser.get(path)).status, 404, path)
  assert.equal((await browser.get('/api/me')).status, 200)
})

test('no page or address hands out a setup link', async (t) => {
  const home = await start(t)
  const link = home.newLink()
  const browser = new Browser(home)
  for (const path of ['/', (await frameOf(browser, 'terminal')).replace('frames/terminal/', 'app.js'), '/api/state', '/api/me', '/api/link'])
    assert.ok(!JSON.stringify((await browser.get(path)).body).includes(link))
  for (const path of ['link', 'setup/link', 'reset', 'setup/new'])
    assert.equal((await browser.post(`/api/${path}`)).status, 404)
})

test('listens on this computer only, on both addresses of localhost', async (t) => {
  const listener = await localhostPort(0)
  t.after(() => listener.close())
  await assert.rejects(localhostPort(listener.port), { code: 'EADDRINUSE' })
  const { readdirSync, readFileSync, readlinkSync } = await import('node:fs')
  // Another program can use the same number on an address of its own.
  const ours = new Set(readdirSync('/proc/self/fd').map((fd) => { try { return /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/self/fd/${fd}`))?.[1] } catch { return undefined } }))
  const hex = listener.port.toString(16).toUpperCase().padStart(4, '0')
  const listening = ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((f) => readFileSync(f, 'utf8').split('\n'))
    .map((line) => line.trim().split(/\s+/)).filter((c) => c[3] === '0A' && c[1]?.endsWith(`:${hex}`) && ours.has(c[9])).map((c) => c[1]!.split(':')[0])
  assert.deepEqual(listening.sort(), ['00000000000000000000000001000000', '0100007F'])
})

test('the listener can be replaced: the same app behind a Unix socket', async (t) => {
  const home = await start(t)
  const path = join(home.folder, 'web.sock')
  const listener = asListener([await open({ path })])
  t.after(() => listener.close())
  const site = { host: 'home.example.org', origin: 'https://home.example.org', rpId: 'home.example.org', cookie: { name: '__Host-home_base', secure: true }, localOnly: false }
  listener.serve(createApp(site, home.store, { sections: [] }))
  const ask = (host: string) => new Promise((done) => {
    request({ socketPath: path, path: '/api/state', headers: { Host: host } }, (res) => {
      res.resume()
      done(res.statusCode)
    }).end()
  })
  assert.equal(await ask('home.example.org'), 200)
  assert.equal(await ask('localhost'), 421)
})

test('someone at 127.0.0.1 gets a page that points to localhost', async (t) => {
  const { browser } = await setUpHome(t)
  const answer = await browser.get('/', { Host: `127.0.0.1:${browser.port}`, Accept: 'text/html,*/*' })
  assert.equal(answer.status, 421)
  assert.match(answer.headers['content-type'], /^text\/html/)
  assert.ok(answer.body.includes(`<a href="${browser.home.site.origin}/">`))
})
