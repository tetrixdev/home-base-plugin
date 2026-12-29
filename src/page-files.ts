/**
 * The files of the pages. All but the first page have an address that names their version, so a
 * browser keeps them for good and a page never gets a file of another version. Nothing in them is
 * private: they are the same for everyone, signed in or not.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import type { Content } from './app.ts'
import { place } from './packages.ts'
import type { Site } from './site.ts'

interface PageFile {
  type: string
  body: Buffer
  headers?: Record<string, string>
  /** Made when it is first asked for. */
  small?: Promise<Buffer>
}

/** What no page of ours may ask of a device. */
export const NEVER = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
export const HTML = 'text/html; charset=utf-8'
const CSS = 'text/css; charset=utf-8'
const JS = 'text/javascript; charset=utf-8'
/** Hardly larger than the best, in a tenth of the time. */
const QUALITY = 9
const compress = promisify(brotliCompress)

const web = new URL('../web/', import.meta.url)
const read = (name: string) => readFileSync(new URL(name, web))

export class PageFiles {
  /** Where the files of this version are: /v/<version>/ */
  readonly at: string
  #origin: string
  /** Those whose address stays the same. They say which version the rest is. */
  #first: Map<string, PageFile>
  #files: Map<string, PageFile>

  constructor(site: Site, content: Content) {
    this.#origin = site.origin
    const files = allFiles(site, content)
    const hash = createHash('sha256')
    for (const [name, { body, headers = {} }] of files) hash.update(JSON.stringify([name, body.length, headers])).update(body)
    this.at = `/v/${hash.digest('base64url').slice(0, 16)}/`
    this.#files = new Map([...files].map(([name, file]) => [this.at + name, { ...file, headers: inPlace(file.headers, this.at) }]))
    this.#first = new Map(Object.entries({ '/': 'index.html', '/page': 'page/index.html' }).map(([path, name]) => {
      const file = this.#files.get(this.at + name)!
      this.#files.delete(this.at + name)
      return [path, { ...file, body: Buffer.from(file.body.toString().replace(/(href|src)="\/(?=[\w/-]+\.)/g, `$1="${this.at}`)) }]
    }))
  }
  /** The page of a section. */
  frame = (id: string) => `${this.at}frames/${id}/`

  /** False: there is no such file. */
  async send(path: string, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const first = this.#first.get(path)
    const file = first ?? this.#files.get(path)
    if (!file) return this.#newer(path, res)
    const { type, body, headers } = file
    const small = /(^|,)\s*br\s*(,|$)/.test(String(req.headers['accept-encoding'] ?? ''))
    const sent = small ? await (file.small ??= compress(body, { params: { [constants.BROTLI_PARAM_QUALITY]: QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } })) : body
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': sent.length, Vary: 'Accept-Encoding',
      ...(!first && { 'Cache-Control': 'public, max-age=31536000, immutable' }),
      ...(small && { 'Content-Encoding': 'br' }), ...headers,
    }).end(sent)
    return true
  }
  /** What was loading while home base was updated asks for files that are gone. The page begins again. */
  #newer(path: string, res: ServerResponse): boolean {
    const [, frame, script] = /^\/v\/[\w-]+\/(frames\/[\w-]+\/)?([\w-]+\.js)?$/.exec(path) ?? []
    if ((!frame && !script) || path.startsWith(this.at)) return false
    if (script) res.writeHead(200, { 'Content-Type': JS, ...(frame && LOADABLE) }).end(frame ? "parent.postMessage({ newer: true }, '*')" : 'location.reload()')
    // The page of a section, which asks for that script.
    else res.writeHead(200, { 'Content-Type': HTML, 'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; script-src ${this.#origin}${path}all.js; frame-ancestors ${this.#origin}` })
      .end('<!doctype html><html lang="en"><title>Home base</title><script src="all.js"></script></html>')
    return true
  }
}

/** One with a place of its own says so on every page and in the tab, so that nobody takes it for the other. */
const marked = (page: Buffer): Buffer => place === null ? page : Buffer.from(page.toString()
  .replace('<title>', `<title>${place.toUpperCase()} - `).replace('<body>', `<body>\n  <p id="place">${place.toUpperCase()}</p>`))

// A sandboxed page has no origin, so to the browser even its own files come from elsewhere.
const LOADABLE = { 'Cross-Origin-Resource-Policy': 'cross-origin' }
/** Stands for the address of this version in a header. */
const HERE = '/v/here/'
const inPlace = (headers: Record<string, string> = {}, at: string) =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, value.replaceAll(HERE, at)]))

function allFiles(site: Site, content: Content): Map<string, PageFile> {
  const files = new Map<string, PageFile>([
    ['index.html', {
      type: HTML,
      body: marked(read('index.html')),
      headers: {
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; " +
          // The second in full, because browsers disagree on whether 'self' is that too.
          `connect-src 'self' ${site.origin.replace('http', 'ws')}/live/voice; ` +
          "frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Cross-Origin-Opener-Policy': 'same-origin',
        // Only this page may ask for the microphone, and only when there is something that uses it. Never a frame.
        ...(content.sections.some(({ helpers }) => helpers) && { 'Permissions-Policy': NEVER.replace('microphone=()', 'microphone=(self)') }),
      },
    }],
    ['style.css', { type: CSS, body: read('style.css') }],
    // Around the small pages that Claude makes: see web/page/page.js.
    ['page/index.html', {
      type: HTML,
      body: read('page/index.html'),
      headers: {
        'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src ${site.origin}${HERE}frames/locked.html; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        'Cross-Origin-Opener-Policy': 'same-origin',
      },
    }],
    ...['page.css', 'inside.css'].map((name): [string, PageFile] => [`page/${name}`, { type: CSS, body: read(`page/${name}`) }]),
    ...['page.js', 'inside.js'].map((name): [string, PageFile] => [`page/${name}`, { type: JS, body: read(`page/${name}`) }]),
    ...['steady.js', 'app.js', 'keys.js', 'voice.js', 'call.js', 'sound.js', 'files.js'].map((name): [string, PageFile] => [name, { type: JS, body: read(name) }]),
    ['passkeys.js', { type: JS, body: readFileSync(new URL('../dist/bundle/index.umd.min.js', import.meta.resolve('@simplewebauthn/browser'))) }],
    // Asked for only when a QR code is shown.
    ['qr.js', { type: JS, body: readFileSync(new URL(import.meta.resolve('uqr'))) }],
    // For HTML of others, such as a card of a tool: posted into this page, which can reach nothing and nobody.
    ['frames/locked.html', {
      type: HTML,
      body: read('locked.html'),
      headers: {
        'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
          "img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; webrtc 'block'",
        // A process of its own in Chrome and Edge, or one that never stops working holds up the whole tab, for a reload too. Tried.
        'Document-Isolation-Policy': 'isolate-and-require-corp',
        'X-DNS-Prefetch-Control': 'off',
      },
    }],
  ])
  // Shows a PDF that is posted into it. What draws it is large and reads what others made, so it is apart: loaded only then, and it can reach nothing.
  const pdf = `${site.origin}${HERE}frames/pdf/`
  const package_ = (name: string) => new URL(`../${name}`, import.meta.resolve('pdfjs-dist'))
  files.set('frames/pdf/', {
    type: HTML,
    body: read('pdf/index.html'),
    headers: {
      'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; script-src ${pdf}; worker-src blob:; style-src ${pdf} 'unsafe-inline'; img-src blob: data:; font-src blob: data:; ` +
        `base-uri 'none'; form-action 'none'; webrtc 'block'`,
    },
  })
  files.set('frames/pdf/pdf.css', { type: CSS, body: read('pdf/pdf.css'), headers: LOADABLE })
  for (const [name, from] of Object.entries({
    'script.js': new URL('pdf/script.js', web), 'pdf.js': package_('legacy/build/pdf.min.mjs'), 'worker.js': package_('legacy/build/pdf.worker.min.mjs'),
    'openjpeg_nowasm_fallback.js': package_('wasm/openjpeg_nowasm_fallback.js'), 'jbig2_nowasm_fallback.js': package_('wasm/jbig2_nowasm_fallback.js'),
  })) files.set(`frames/pdf/${name}`, { type: JS, body: readFileSync(from), headers: { ...LOADABLE, 'Access-Control-Allow-Origin': '*' } })
  for (const { id, frame, files: more = {} } of content.sections) {
    const at = `frames/${id}/`
    const from = `${site.origin}${HERE}${at}`
    const own: Record<string, URL> = { 'script.js': new URL('script.js', frame), 'style.css': new URL('style.css', web), ...more }
    const page = readFileSync(new URL('index.html', frame), 'utf8')
    const { html, script, sheet } = together(page, (name) => readFileSync(own[name]!, 'utf8'))
    files.set(at, {
      type: HTML,
      body: Buffer.from(html),
      headers: {
        // The sandbox is here as well as on the <iframe>, so it also holds when opened directly.
        // A terminal writes its colours as inline styles; scripts still only come from our files.
        // Full addresses, because browsers disagree on what 'self' is for a page without an origin.
        'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; script-src ${from}; ` +
          // Also where a card may go by itself: nowhere, or an address could carry something out.
          `frame-src ${site.origin}${HERE}frames/locked.html ${pdf}; ` +
          // Pictures only from what the page itself holds, so none can tell the outside anything.
          `style-src ${from} 'unsafe-inline'; img-src blob: data:; ` +
          `connect-src ${site.origin.replace('http', 'ws')}/live/${id}; base-uri 'none'; form-action 'none'; frame-ancestors ${site.origin}`,
      },
    })
    files.set(`${at}all.css`, { type: CSS, body: Buffer.from(sheet), headers: LOADABLE })
    files.set(`${at}all.js`, { type: JS, body: Buffer.from(script), headers: LOADABLE })
  }
  return files
}

/**
 * A page with its scripts, and its styles, as one file each, in the order the page names them. Chrome
 * keeps nothing for a page without an origin, so each file apart would be a wait every time.
 */
function together(page: string, read: (name: string) => string): { html: string; script: string; sheet: string } {
  const take = (html: string, tag: RegExp, one: string) => {
    const found = [...html.matchAll(tag)].map(([whole, name]) => ({ whole, body: read(name!) }))
    const last = found.length - 1
    return { bodies: found.map(({ body }) => body), html: found.reduce((rest, { whole }, i) => rest.replace(whole, i < last ? '' : one), html) }
  }
  const styles = take(page, /<link rel="stylesheet" href="([^"]+)">/g, '<link rel="stylesheet" href="all.css">')
  const scripts = take(styles.html, /<script src="([^"]+)" defer><\/script>/g, '<script src="all.js" defer></script>')
  // A script can end in a comment, or without a semicolon.
  return { html: scripts.html, script: scripts.bodies.join('\n;\n'), sheet: styles.bodies.join('\n') }
}
