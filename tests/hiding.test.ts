import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { Cleaner, Hider, longEnough } from '../src/hiding.ts'

const letters = (n: number) => randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n)
const plain = letters(40)
const odd = `${letters(9)}/${letters(6)}+"${letters(7)}&=<${letters(8)}'\\${letters(6)}`
const file = `-----BEGIN MADE UP KEY-----\n${[64, 64, 64, 20].map(letters).join('\n')}\n-----END MADE UP KEY-----\n`
const all = new Hider([{ name: 'plain', value: plain }, { name: 'odd', value: odd }, { name: 'file', value: file }])

/** The longest piece of the key that can still be read, with everything between its signs left out. */
function left(text: string, key: string): number {
  const bare = (each: string) => each.replace(/\x1b\[[\d;]*[A-Za-z]|[\s\\]/g, '')
  const [shown, whole] = [bare(text), bare(key)]
  let most = 0
  for (let from = 0; from < whole.length; from++) while (shown.includes(whole.slice(from, from + most + 1)) && from + most < whole.length) most++
  return most
}
const b64 = (text: string) => Buffer.from(text).toString('base64')

test('a key is hidden in every ordinary way of writing it', () => {
  const written: Record<string, [string, string][]> = {
    'as it is': [[`TOKEN=${plain};`, plain], [`TOKEN=${odd}`, odd]],
    'JSON, also twice': [[JSON.stringify({ odd }), odd], [JSON.stringify(JSON.stringify({ odd })), odd]],
    'JSON as PHP writes it': [[JSON.stringify(odd).replaceAll('/', '\\/'), odd]],
    'JSON as Go writes it': [[JSON.stringify(odd).replace(/[&<>]/g, (s) => `\\u00${s.charCodeAt(0).toString(16)}`), odd]],
    'HTML': [[odd.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'), odd]],
    'a web address': [[`?a=${encodeURIComponent(odd)}`, odd], [encodeURIComponent(odd).toLowerCase() === '' ? '' : encodeURIComponent(plain), plain]],
    'the shell, with a backslash before each sign': [[odd.replace(/[^\w]/g, '\\$&'), odd]],
    'coloured halfway, as grep does': [[`\x1b[01;31m\x1b[K${plain.slice(0, 5)}\x1b[m\x1b[K${plain.slice(5)}`, plain]],
    'cut in lines': [[plain.replace(/.{10}/g, '$&\n'), plain]],
    'UTF-16': [[Buffer.from(plain, 'utf16le').toString('latin1'), plain]],
    'only the first 20 signs': [[plain.slice(0, 20), plain]],
    'a file with line numbers': [[file.split('\n').map((line, i) => `${i}\t${line}`).join('\n'), file.split('\n').slice(1, 5).join('')]],
  }
  for (const [how, tries] of Object.entries(written)) for (const [text, key] of tries) {
    assert.ok(left(all.cleanText(text), key) < 12, `${how}: ${all.cleanText(text)}`)
    assert.match(all.cleanText(text), /\[hidden: (plain|odd|file)\]/, how)
  }
  for (const before of ['', 'u', 'us', 'user:']) {
    const coded = b64(`${before}${plain}`)
    assert.ok(left(all.cleanText(coded), coded.slice(Math.ceil(before.length * 4 / 3) + 1, -4)) < 12, `base64 after "${before}"`)
    const wrapped = b64(`${'x'.repeat(37)}${before}${plain}`).replace(/.{76}/g, '$&\n')
    assert.match(all.cleanText(wrapped), /\[hidden: plain\]/, 'base64 in lines')
  }
  const hex = Buffer.from(plain).toString('hex')
  assert.ok(left(all.cleanText(hex.replace(/.{4}/g, '$& ')), hex) < 12, 'hex in groups')
})
test('a key in a web address is hidden, whichever signs a program writes as a code', () => {
  const signs = "aB3'dE5!gH7(jK9)mN2*pQ4~sT6/uV8+wX1 yZ0&k=%41b"
  const lines = `${'Ab+C/dE9f'.repeat(4)}\n${'Gh/I+jK8l'.repeat(4)}`
  const small = (text: string) => text.replace(/%../g, (code) => code.toLowerCase())
  const quoted = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)
  const ways: Record<string, (key: string) => string> = {
    'encodeURIComponent': encodeURIComponent,
    'encodeURI': encodeURI,
    'a web form': (key) => new URLSearchParams({ key }).toString().slice(4),
    'quote of Python': (key) => quoted(key).replaceAll('%2F', '/'),
    'quote_plus of Python, and curl': (key) => quoted(key).replaceAll('%20', '+'),
    'small letters': (key) => small(quoted(key)),
    'half of them': (key) => quoted(key).replace(/%2[789A]/g, (code, at: number) => at % 2 ? code : decodeURIComponent(code)),
    'twice': (key) => encodeURIComponent(encodeURIComponent(key)),
    'as .NET writes it in JSON': (key) => key.replace(/[&'+<>]/g, (sign) => `\\u00${sign.charCodeAt(0).toString(16).toUpperCase()}`),
  }
  for (const key of [signs, lines]) {
    const hider = new Hider([{ name: 'it', value: key }])
    for (const [how, write] of Object.entries(ways)) {
      const text = `{"at":"https://x.example/?key=${write(key).replaceAll('\n', '\\n')}&then=%41+1"}`
      const wanted = '{"at":"https://x.example/?key=[hidden: it]&then=%41+1"}'
      assert.equal(hider.cleanText(text), wanted, how)
      for (const size of [1, 2, 3, 7]) {
        const cleaner = new Cleaner(() => hider)
        const shown: Buffer[] = []
        for (let at = 0; at < text.length; at += size) shown.push(cleaner.add(Buffer.from(text.slice(at, at + size))))
        assert.equal(Buffer.concat([...shown, cleaner.flush()]).toString(), wanted, `${how}, in pieces of ${size}`)
      }
    }
  }
  assert.equal(new Hider([{ name: 'it', value: signs }]).cleanText('100% of 1+1 is %41 and %zz%'), '100% of 1+1 is %41 and %zz%')
})
test('a key with other letters and signs is hidden, whichever way they are written', () => {
  const codes = (text: string, write: (code: number) => string) => text.replace(/[^\w]/g, (sign) => write(sign.charCodeAt(0)))
  const inHtml = (text: string) => codes(text, (code) => ({ 38: '&amp;', 60: '&lt;', 62: '&gt;', 34: '&quot;', 39: '&#039;' })[code] ?? String.fromCharCode(code))
  const ways: Record<string, (key: string) => string | Buffer> = {
    'UTF-8': (key) => key,
    'UTF-16': (key) => Buffer.from(key, 'utf16le'),
    'UTF-16, the other way round': (key) => Buffer.from(key, 'utf16le').swap16(),
    'Latin-1': (key) => Buffer.from(key, 'latin1'),
    'JSON of Python': (key) => codes(key, (code) => code < 128 ? String.fromCharCode(code) : `\\u${code.toString(16).padStart(4, '0')}`),
    'HTML': inHtml,
    'HTML, twice': (key) => inHtml(inHtml(key)),
    'HTML with numbers': (key) => codes(key, (code) => `&#${code};`),
    'HTML with other numbers': (key) => codes(key, (code) => `&#x${code.toString(16).toUpperCase()};`),
  }
  for (const key of ["aB3dE5\u00e9gH7jK9mN\u00fc2pQ4sT6u\u00e98wX1y\u00f1", "aB3'dE5&gH7<jK9>mN2'pQ4&sT6/uV8+wX"]) {
    const hider = new Hider([{ name: 'it', value: key }])
    for (const [how, write] of Object.entries(ways)) {
      const text = Buffer.concat([Buffer.from('a&b=1 '), Buffer.from(write(key)), Buffer.from(how.startsWith('UTF-16') ? '|' : ' &amp; x&')])
      const shown = hider.clean(text).ready
      assert.equal(shown.toString('latin1').replaceAll('\0', ''), `a&b=1 [hidden: it]${how.startsWith('UTF-16') ? '|' : ' &amp; x&'}`, how)
      for (const size of [1, 2, 3, 7]) {
        const cleaner = new Cleaner(() => hider)
        const parts: Buffer[] = []
        for (let at = 0; at < text.length; at += size) parts.push(cleaner.add(text.subarray(at, at + size)))
        assert.deepEqual(Buffer.concat([...parts, cleaner.flush()]), shown, `${how}, in pieces of ${size}`)
      }
    }
  }
  const page = '<a href="/?a=1&amp;b=2&lt=3">it&#39;s caf\u00e9 &lt;b&gt; &unknown; &#; &</a>'
  assert.equal(all.cleanText(page), page)
})
test('a key in short lines, or with a colour every few signs, is hidden, in JSON too, where those are written out', () => {
  const says = (text: string, how: string) => {
    const shown = all.cleanText(text)
    // Signs of the line ends stand between, so look at what is left without those.
    assert.ok(left(shown.replace(/\\+[nrt]|\\+u00[0-9a-f]{2}(\[[\d;]*[A-Za-z])?/g, ''), plain) < 12, `${how}: ${shown}`)
    assert.match(shown, /\[hidden: plain\]/, how)
    assert.ok(all.finds(text), `${how}: found`)
  }
  for (const size of [4, 5, 7, 8, 10, 11, 12, 15, 20]) for (const by of ['\n', '\r\n', '\n  ', '\x1b[0m\n\x1b[31m', '\x1b[01;31m\x1b[K']) {
    const cut = plain.replace(new RegExp(`.{${size}}(?=.)`, 'g'), `$&${by}`)
    for (const [how, text] of [['as it is', cut], ['JSON', JSON.stringify({ a: 1, key: cut })], ['JSON twice', JSON.stringify(JSON.stringify({ key: cut }))]] as const) says(text, `${how}, per ${size}, ${JSON.stringify(by)}`)
  }
  // And no more than that.
  for (const text of [JSON.stringify({ path: 'C:\\new\\readme', lines: 'one\ntwo\r\nthree', red: '\x1b[31mred\x1b[0m' }), JSON.stringify(letters(400).replace(/.{8}/g, '$&\n'))]) assert.equal(all.cleanText(text), text)
})
test('the same when it comes in pieces, wherever it is cut', () => {
  for (const size of [4, 8, 11, 20]) for (const by of ['\n', '\r\n    ', '\x1b[0m\n\x1b[31m']) {
    const cut = plain.replace(new RegExp(`.{${size}}(?=.)`, 'g'), `$&${by}`)
    for (const text of [cut, JSON.stringify({ a: 1, key: cut, b: 'C:\\new' }), JSON.stringify(JSON.stringify({ key: cut }))]) {
      const whole = all.cleanText(text), bytes = Buffer.from(text)
      const inPieces = (ends: number[]) => {
        const cleaner = new Cleaner(() => all)
        const shown = ends.map((end, i) => Buffer.from(cleaner.add(bytes.subarray(ends[i - 1] ?? 0, end))))
        return Buffer.concat([...shown, cleaner.flush()]).toString()
      }
      for (let at = 1; at < bytes.length; at++) assert.equal(inPieces([at, bytes.length]), whole, `per ${size}, ${JSON.stringify(by)}, cut at ${at}`)
      for (const step of [1, 2, 3, 7]) assert.equal(inPieces(Array.from({ length: Math.ceil(bytes.length / step) }, (_, i) => Math.min(bytes.length, (i + 1) * step))), whole, `per ${size}, ${JSON.stringify(by)}, in pieces of ${step}`)
    }
  }
})
test('what is no key stays as it is, to the byte', () => {
  const bytes = randomBytes(200_000)
  assert.ok(all.clean(bytes).ready.equals(bytes))
  const words = `The quick brown fox. ${letters(500)} [hidden: other] ${'ab '.repeat(500)}`
  assert.equal(all.cleanText(words), words)
  const none = new Hider([])
  assert.equal(none.cleanText(plain), plain)
  // The beginning is the same for everybody.
  const anthropic = new Hider([{ name: 'a', value: `sk-ant-api03-${plain}` }])
  assert.equal(anthropic.cleanText('it begins with sk-ant-api03-...'), 'it begins with sk-ant-api03-...')
  assert.equal(anthropic.cleanText(`sk-ant-api03-${plain}!`), 'sk-ant-api03-[hidden: a]!')
  assert.equal(all.cleanText('-----BEGIN MADE UP KEY-----'), '-----BEGIN MADE UP KEY-----')
})
test('a key that comes in pieces', () => {
  const text = Buffer.from(`before ${plain} between \x1b[31m${plain.slice(0, 7)}\x1b[0m${plain.slice(7)}${odd}\nand after`)
  const whole = all.clean(text).ready.toString()
  assert.equal(whole.match(/hidden/g)!.length, 3)
  for (const size of [1, 2, 3, 5, 11, 40]) {
    const cleaner = new Cleaner(() => all)
    const shown: Buffer[] = []
    for (let at = 0; at < text.length; at += size) shown.push(Buffer.from(cleaner.add(text.subarray(at, at + size))))
    shown.push(cleaner.flush())
    assert.equal(Buffer.concat(shown).toString(), whole, `in pieces of ${size}`)
  }
  // Nothing waits after the answer of a tool server.
  const line = new Cleaner(() => all)
  assert.equal(line.add(Buffer.from('{"id":1}\n')).toString(), '{"id":1}\n')
  assert.ok(!line.waits)
})
test('a key that comes with a pause: what follows the pause is judged with what came before', () => {
  const short = new Hider([{ name: 'short', value: 'q7W!x9Zk' }])
  for (const [hider, key, cut] of [[all, plain, 11], [all, plain, 3], [all, plain, 25], [short, 'q7W!x9Zk', 4], [short, 'q7W!x9Zk', 6]] as const) {
    const cleaner = new Cleaner(() => hider)
    const shown = [cleaner.add(Buffer.from(`is ${key.slice(0, cut)}`)), cleaner.flush(), cleaner.add(Buffer.from(`${key.slice(cut)} and more\n`)), cleaner.flush()].map(String).join('')
    assert.match(shown, /\[hidden: (plain|short)\] and more\n$/, `cut after ${cut}`)
    assert.ok(left(shown, key) <= Math.min(cut, 11), `cut after ${cut}: ${shown}`)
  }
})
test('the beginning of a key waits longer than the rest, so little of it is seen before a pause', () => {
  const short = new Hider([{ name: 'short', value: 'q7W!x9Zk4' }])
  for (const [hider, key] of [[short, 'q7W!x9Zk4'], [all, plain]] as const) for (let cut = 1; cut < key.length; cut++) {
    const cleaner = new Cleaner(() => hider)
    const before = [cleaner.add(Buffer.from(`it is ${key.slice(0, cut)}`)), cleaner.most()].map(String).join('')
    assert.ok(before.startsWith('it is '), `cut after ${cut}: what is before it is shown`)
    assert.ok(left(before, key) <= 3, `cut after ${cut}: ${before}`)
    const after = [cleaner.add(Buffer.from(`${key.slice(cut)} and more\n`)), cleaner.most()].map(String).join('')
    assert.match(before + after, /\[hidden: (short|plain)\] and more\n$/, `cut after ${cut}`)
    assert.ok(!cleaner.waits)
  }
  // The beginning of a key can come back inside it.
  for (const key of ['abcdQ7xW2pRabcdT5yLm9Z', 'abcdXabcd']) for (let cut = 1; cut <= key.length; cut++) {
    const cleaner = new Cleaner(() => new Hider([{ name: 'it', value: key }]))
    const shown = [cleaner.add(Buffer.from(`<${key.slice(0, cut)}`)), cleaner.most(), cleaner.add(Buffer.from(`${key.slice(cut)}>`)), cleaner.flush()].map(String).join('')
    assert.ok(left(shown, key) <= 3, `${key} cut after ${cut}: ${shown}`)
  }
  // Ordinary text does not wait, and the beginning of a key alone is shown in the end.
  const cleaner = new Cleaner(() => short)
  assert.equal(`${cleaner.add(Buffer.from('Continue? [y/n] q7'))}${cleaner.most()}`, 'Continue? [y/n] q7')
  assert.ok(!cleaner.waits)
  assert.equal(`${cleaner.add(Buffer.from('W!x'))}${cleaner.most()}`, '')
  assert.ok(cleaner.waits)
  assert.equal(cleaner.flush().toString(), 'W!x')
  assert.equal(new Hider([{ name: 'it', value: 'KpM+ACG!' }]).cleanText(encodeURIComponent('KpM+ACG!')), '[hidden: it]')
})
test('a lot without any sign that counts does not pile up', () => {
  for (const [what, signs] of Object.entries({ zeros: '\0', 'line ends': '\n', 'spaces and line ends': '   \n', 'line ends of Windows': '\r\n' })) {
    const cleaner = new Cleaner(() => all)
    cleaner.add(Buffer.from('x'))
    const piece = Buffer.from(signs.repeat(65_536 / signs.length))
    const begin = performance.now()
    let length = 0
    for (let i = 0; i < 400; i++) length += cleaner.add(piece).length
    length += cleaner.flush().length
    assert.equal(length, 400 * piece.length + 1, what)
    assert.ok(performance.now() - begin < 3000, what)
  }
})
test('JSON stays JSON when a key begins with a sign that is escaped', () => {
  const quoted = `"${letters(20)}`
  assert.deepEqual(JSON.parse(new Hider([{ name: 'q', value: quoted }]).cleanText(JSON.stringify({ a: quoted }))), { a: '[hidden: q]' })
})
test('long enough is counted the way it is looked for', () => {
  assert.ok(!longEnough('my dog 12'))
  assert.ok(!longEnough('a\\b\\c\\d\\e'))
  assert.ok(longEnough('my big dog 12'))
})
test('fast enough to stand between', () => {
  const many = new Hider(Array.from({ length: 200 }, (_, i) => ({ name: `k${i}`, value: letters(40) })))
  const log = Buffer.from('2026-01-01 12:00:00 GET /api/things/12345 200 some ordinary words\n'.repeat(80_000))
  many.clean(log.subarray(0, 1e6))
  const begin = performance.now()
  many.clean(log)
  const took = performance.now() - begin
  assert.ok(took < 1500, `${(log.length / 1e6).toFixed(1)} MB took ${took.toFixed()} ms`)
})
test('what this does not do', () => {
  for (const text of [[...plain].reverse().join(''), gzipSync(plain).toString('base64')]) assert.equal(all.cleanText(text), text)
})
