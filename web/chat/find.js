/**
 * Where words stand in what is on the page, however they are divided over its elements. Capitals
 * and accents do not count, as in the search on the server.
 */
Object.assign(window, { chatFind: (/** @type {HTMLElement} */ element, /** @type {string} */ words) => {
  const plain = (/** @type {string} */ text) => text.normalize('NFC').toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '')
  const word = plain(words).split(/\s+/).find(Boolean)
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let whole = ''
  /** @type {{ node: Text, from: number }[]} */
  const parts = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const { data } = /** @type {Text} */ (node)
    parts.push({ node: /** @type {Text} */ (node), from: whole.length })
    // Letter for letter, so that a place in it is a place in the text.
    whole += [...data].map((letter) => { const one = plain(letter); return one.length === letter.length ? one : letter }).join('')
  }
  const at = word ? whole.indexOf(word) : -1
  if (at < 0) return null
  const place = (/** @type {number} */ n) => /** @type {{ node: Text, from: number }} */ (parts.findLast(({ from }) => from <= n))
  const range = document.createRange()
  const [first, last] = [place(at), place(at + /** @type {string} */ (word).length - 1)]
  range.setStart(first.node, at - first.from)
  range.setEnd(last.node, at + /** @type {string} */ (word).length - last.from)
  // It can stand in a part that is folded.
  for (let up = first.node.parentElement; up && up !== element; up = up.parentElement) if (up.tagName === 'DETAILS') /** @type {HTMLDetailsElement} */ (up).open = true
  const highlights = /** @type {any} */ (CSS).highlights
  if (highlights) {
    highlights.set('found', new /** @type {any} */ (window).Highlight(range))
    setTimeout(() => highlights.delete('found'), 6000)
  }
  return range
} })
