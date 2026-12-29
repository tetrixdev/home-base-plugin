/**
 * Files between the chat and the server. The chat's frame has no network and no session, so it
 * hands a file to this page, which sends it in pieces, and asks for one by its id.
 */

/** Below what nginx lets through at once if it is not told otherwise. */
const PIECE = 512 * 1024
/** Waits between tries when the connection is away. Together about a minute: a phone that changes networks, or home base starting again. */
const AGAIN = [500, 1000, 2000, 4000, 8000, 15_000, 30_000]
/** Being sent now, so that it can be stopped. @type {Map<string, AbortController>} */
const sending = new Map()

class Refused extends Error {}

/** @param {string} path @param {RequestInit} [more] @param {AbortSignal} [signal] */
async function call(path, more, signal) {
  for (let tries = 0; ; tries++) {
    const answer = await fetch(`/api/files/${path}`, {
      ...more, signal: signal ?? null, headers: { 'X-Home-Base-Key': localStorage.getItem('key') ?? '', ...more?.headers },
    }).catch(() => null)
    signal?.throwIfAborted()
    if (answer?.ok) return answer
    // 502 to 504 come from a web server in front of a home base that is away.
    if (answer && ![502, 503, 504].includes(answer.status)) throw new Refused((await answer.json().catch(() => ({}))).error ?? 'Something went wrong.')
    const wait = AGAIN[tries]
    if (wait === undefined) throw new Refused('Home base does not answer.')
    await new Promise((next) => setTimeout(next, wait))
    signal?.throwIfAborted()
  }
}
/** @param {string} path @param {object} body @param {AbortSignal} [signal] */
const post = async (path, body, signal) => (await call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, signal)).json()
const drop = (/** @type {string} */ id) => void post('drop', { id }).catch(() => { /* the server forgets it by itself later */ })

/** @param {string} key @param {File} file @param {Blob | null} view @param {(message: object) => void} tell */
async function send(key, file, view, tell) {
  const stop = new AbortController()
  sending.set(key, stop)
  let id = ''
  try {
    const all = file.size + (view?.size ?? 0)
    const made = await post('begin', { name: file.name, type: file.type, size: file.size, viewSize: view?.size ?? 0 }, stop.signal)
    id = made.id
    let done = 0
    for (const [part, blob] of /** @type {[string, Blob][]} */ ([...(view ? [['view', view]] : []), ['file', file]])) {
      for (let at = 0; at < blob.size;) {
        const body = await blob.slice(at, at + PIECE).arrayBuffer().catch(() => { throw new Refused('This file could not be read.') })
        const { at: now } = await (await call(`piece?id=${id}&part=${part}&at=${at}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body }, stop.signal)).json()
        done += now - at
        at = now
        tell({ file: 'sent', key, part: done / all })
      }
    }
    tell({ file: 'ready', key, made })
  } catch (error) {
    if (id) drop(id)
    if (!stop.signal.aborted) tell({ file: 'failed', key, why: error instanceof Refused ? error.message : 'This file could not be sent.' })
  } finally {
    sending.delete(key)
  }
}

/** What the chat asks. @param {any} data @param {(message: object) => void} tell */
export async function files(data, tell) {
  const { file: what, key, id } = data
  if (what === 'send' && typeof key === 'string' && data.what instanceof File) return send(key, data.what, data.view instanceof Blob ? data.view : null, tell)
  if (what === 'stop') return sending.get(key)?.abort()
  if (typeof id !== 'string') return
  const query = new URLSearchParams({ id })
  if (what === 'drop') drop(id)
  else if (what === 'view' || what === 'start' || what === 'whole') {
    try {
      tell({ file: 'got', what, id, bytes: await (await call(what === 'start' ? `start?${query}` : `read?${query}&part=${what === 'view' ? 'view' : 'file'}`)).arrayBuffer() })
    } catch (error) {
      tell({ file: 'got', what, id, why: /** @type {Error} */ (error).message })
    }
  } else if (what === 'save') {
    try {
      const url = URL.createObjectURL(await (await call(`read?${query}`)).blob())
      Object.assign(document.createElement('a'), { href: url, download: String(data.name) }).click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      tell({ file: 'saved', id })
    } catch (error) {
      tell({ file: 'saved', id, why: /** @type {Error} */ (error).message })
    }
  }
}
