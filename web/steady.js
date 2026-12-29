/**
 * The one rule for everything that must not be pressed by accident: a press counts only if it was
 * made after its button had stood still in sight for 0.6 s, in pictures the page could really draw.
 *
 * So a press meant for something else that was there before does not count, nor one that waited in
 * line while the page was busy. All times are of the clock that runs from when a page was opened
 * (performance.now, event.timeStamp); it cannot be set. Another page has another one, so times never
 * go from one to the other as they are.
 */
{
const STILL = 600
/** Longer between two pictures: the page was busy, or out of sight. */
const BUSY = 150

/** @param {() => string} where Where it stands now; '' when it cannot be seen. */
function steady(where) {
  let at = ''
  let since = Infinity
  let last = -Infinity
  return {
    /** To be called before every picture. Whether a press can count now. */
    look() {
      const now = performance.now()
      const place = where()
      if (!place || place !== at || now - last > BUSY) since = now
      at = place
      last = now
      return now - since >= STILL
    },
    /** @param {number} made When the press was made. */
    counts: (made) => at !== '' && where() === at && made - since >= STILL,
  }
}
/** Such a button. Until then it can be seen, but not pressed. @template {HTMLElement} T @param {T} button @returns {T} */
function guarded(button) {
  const rule = steady(() => {
    if (!button.isConnected) return ''
    const { left, top } = button.getBoundingClientRect()
    return `${left} ${top}`
  })
  button.inert = true
  let shown = false
  const look = () => {
    shown ||= button.isConnected
    if (shown && !button.isConnected) return
    button.inert = !rule.look()
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
  button.addEventListener('click', (event) => {
    if (rule.counts(event.timeStamp)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
  return button
}
Object.assign(window, { steady, guarded })
}
