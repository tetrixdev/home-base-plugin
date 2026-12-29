/**
 * Shows a PDF, in a frame that can reach nothing and nobody: it gets the bytes from the page around
 * it, once. Drawn by PDF.js as pictures; links and forms in it do nothing, and its scripts do not run.
 */
// @ts-ignore: put beside this one by the server, from the package
import * as pdf from './pdf.js'

const byId = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id))
const HERE = new URL('.', import.meta.url).href
/** Safari draws nothing at all on a larger one. */
const MOST_DOTS = 16_000_000
const STEPS = [0.5, 0.75, 1, 1.5, 2, 3, 4]
const pages = byId('pages')
let zoom = 1

/**
 * The reading goes beside the page, or a heavy file would hold up the chat as well. A frame without
 * an origin gets no worker of the kind that PDF.js makes; one that fetches its code itself it does get.
 * Where that fails too, PDF.js does it in the page. @type {Promise<void>}
 */
const beside = new Promise((done) => {
  pdf.GlobalWorkerOptions.workerSrc = `${HERE}worker.js`
  try {
    const code = new Blob([`import(${JSON.stringify(`${HERE}worker.js`)}).then(() => postMessage('here'), () => postMessage('failed'))`], { type: 'text/javascript' })
    const worker = new Worker(URL.createObjectURL(code))
    const heard = (/** @type {{ data?: unknown }} */ { data }) => {
      // The first word is of PDF.js itself.
      if (data !== 'here' && data !== 'failed') return
      worker.removeEventListener('message', heard)
      if (data === 'here') pdf.GlobalWorkerOptions.workerPort = worker
      done()
    }
    worker.addEventListener('message', heard)
    worker.onerror = () => done()
  } catch { done() }
})

/** A page, and what was drawn of it. @typedef {{ box: HTMLElement, number: number, wide: number, high: number, near: boolean, drawn: number, task: any }} Page */
/** @param {ArrayBuffer} bytes */
async function show(bytes) {
  await beside
  const loading = pdf.getDocument({
    data: bytes, isEvalSupported: false, enableXfa: false, useWasm: false, wasmUrl: HERE, stopAtErrors: false,
    // Pictures in it larger than this are left out, so that a small file cannot take all memory.
    maxImageSize: 100_000_000,
  })
  loading.onPassword = () => { say('This file asks for a password. Download it to open it.'); void loading.destroy() }
  const file = await loading.promise
  const first = (await file.getPage(1)).getViewport({ scale: 1 })
  /** @type {Page[]} */
  const all = Array.from({ length: file.numPages }, (_, i) => {
    const box = document.createElement('div')
    box.className = 'page'
    return { box, number: i + 1, wide: first.width, high: first.height, near: false, drawn: 0, task: null }
  })
  /** As wide as the frame, and never so narrow that nothing can be seen. */
  const width = () => Math.max(100, pages.clientWidth - 16) * zoom
  /** wide: read once for all of them, because after each change the browser would work out the whole page anew. @param {Page} page @param {number} wide */
  function size(page, wide) {
    page.box.style.width = `${wide}px`
    page.box.style.height = `${wide * page.high / page.wide}px`
  }
  function sizeAll() {
    const wide = width()
    for (const page of all) size(page, wide)
  }
  /** @param {Page} page */
  async function draw(page) {
    if (!page.near) {
      page.task?.cancel()
      page.drawn = 0
      return page.box.replaceChildren()
    }
    const sheet = await file.getPage(page.number)
    const { width: across, height } = sheet.getViewport({ scale: 1 })
    Object.assign(page, { wide: across, high: height })
    const wide = width()
    size(page, wide)
    if (!page.near || page.drawn === wide) return
    page.drawn = wide
    page.task?.cancel()
    const scale = Math.min(wide / across * devicePixelRatio, Math.sqrt(MOST_DOTS / (across * height)))
    const viewport = sheet.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.floor(viewport.width))
    canvas.height = Math.max(1, Math.floor(viewport.height))
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', `Page ${page.number}`)
    const task = page.task = sheet.render({ canvas, viewport })
    try {
      await task.promise
      if (page.task === task) page.box.replaceChildren(canvas)
    } catch (error) {
      if (page.task !== task || /** @type {Error} */ (error).name === 'RenderingCancelledException') return
      const words = document.createElement('p')
      words.textContent = 'This page cannot be shown.'
      page.box.replaceChildren(words)
    } finally {
      sheet.cleanup()
    }
  }
  const watch = new IntersectionObserver((seen) => {
    for (const { target, isIntersecting } of seen) {
      const page = /** @type {Page} */ (all.find(({ box }) => box === target))
      page.near = isIntersecting
      void draw(page)
    }
  }, { root: pages, rootMargin: '50% 0px' })
  const at = () => {
    const middle = pages.getBoundingClientRect().top + pages.clientHeight / 2
    // They lie below each other, so it can be found by halves.
    let [low, high] = [0, all.length - 1]
    while (low < high) {
      const half = low + high >> 1
      if (/** @type {Page} */ (all[half]).box.getBoundingClientRect().bottom < middle) low = half + 1
      else high = half
    }
    say(`Page ${low + 1} of ${all.length}`)
  }
  function again() {
    const { scrollTop, scrollHeight, scrollLeft, clientWidth, clientHeight, scrollWidth } = pages
    const [down, right] = [(scrollTop + clientHeight / 2) / scrollHeight, (scrollLeft + clientWidth / 2) / scrollWidth]
    sizeAll()
    // What stood in the middle stays there.
    pages.scrollTo(right * pages.scrollWidth - clientWidth / 2, down * pages.scrollHeight - clientHeight / 2)
    for (const page of all) if (page.near) void draw(page)
    byId('smaller').disabled = zoom === STEPS[0]
    byId('larger').disabled = zoom === STEPS.at(-1)
    at()
  }
  const step = (/** @type {number} */ by) => () => { zoom = STEPS[STEPS.indexOf(zoom) + by] ?? zoom; again() }
  byId('smaller').onclick = step(-1)
  byId('larger').onclick = step(1)
  pages.replaceChildren(...all.map(({ box }) => box))
  sizeAll()
  all.forEach(({ box }) => watch.observe(box))
  pages.onscroll = at
  let wide = pages.clientWidth
  new ResizeObserver(() => { if (pages.clientWidth !== wide) { wide = pages.clientWidth; again() } }).observe(pages)
  at()
}
/** @param {string} words */
function say(words) {
  if (byId('at').textContent !== words) byId('at').textContent = words
}

addEventListener('message', ({ source, data }) => {
  if (source !== parent || !(data?.pdf instanceof ArrayBuffer)) return
  show(data.pdf).catch(() => { if (byId('at').textContent === 'Loading…') say('This file cannot be shown. Download it to open it.') })
}, { once: true })
parent.postMessage({ ready: 'pdf' }, '*')
