/** What helps to read a conversation: when something was said, copying it, and quoting a part of it. */
/**
 * @typedef {{
 *   make: (tag: string, properties?: Record<string, any>, ...children: (Node | string)[]) => any,
 *   button: (label: string, onclick: () => void, className?: string) => any,
 *   copy: (words: string) => void, write: (words: string) => void, items: HTMLElement, quote: HTMLElement,
 * }} Around
 */
Object.assign(window, { chatReading: (/** @type {Around} */ { make, button, copy, write, items, quote }) => {
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
  const whole = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short' })
  const day = (/** @type {number} */ at) => new Date(at).toDateString()
  /** One line for each day, which stays the same element. @type {Map<string, any>} */
  const lines = new Map()

  // Pressing the button takes the selection away first, on some phones.
  let chosen = ''
  /** @type {any} */
  let hiding
  document.addEventListener('selectionchange', () => {
    const selection = getSelection()
    // A triple click ends at the start of what comes next, which can be outside.
    const words = selection?.rangeCount && items.contains(selection.getRangeAt(0).startContainer) ? selection.toString().trim() : ''
    clearTimeout(hiding)
    if (words) chosen = words
    if (words) quote.hidden = false
    else hiding = setTimeout(() => { quote.hidden = true }, 300)
  })
  quote.onpointerdown = quote.onmousedown = (event) => event.preventDefault()
  quote.onclick = () => {
    getSelection()?.removeAllRanges()
    quote.hidden = true
    write(`${chosen.split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')}\n\n`)
  }

  return {
    /** How long something took, in words. Nothing when that does not matter. @param {number} [ms] */
    lasted(ms = 0) {
      const seconds = Math.round(ms / 1000)
      const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60]
      return hours ? `${hours} h ${minutes} min` : minutes ? `${minutes} min${minutes < 10 && seconds % 60 ? ` ${seconds % 60} s` : ''}` : seconds ? `${seconds} s` : ''
    },
    /** How long these took, where what was at the same time counts once. A step is kept when it begins, a thought when it is over. @param {{ kind: string, at?: number, took?: number }[]} items */
    together(items) {
      let [all, until] = [0, 0]
      for (const { from, to } of items.map(({ kind, at = 0, took = 0 }) => kind === 'thought' ? { from: at - took, to: at } : { from: at, to: at + took }).sort((a, b) => a.from - b.from)) {
        all += Math.max(0, to - Math.max(from, until))
        until = Math.max(until, to)
      }
      return all
    },
    /** Under a message. at: from before times were kept there is none. @param {string} words @param {number} [at] */
    foot(words, at) {
      const press = button('Copy', () => copy(words))
      press.setAttribute('aria-label', 'Copy message')
      return make('p', { className: 'foot soft' }, ...(at ? [make('time', { dateTime: new Date(at).toISOString(), title: whole.format(at) }, clock.format(at))] : []), ...(words ? [press] : []))
    },
    /** The line above the first of a day. @param {number | undefined} before @param {number | undefined} at */
    line(before, at) {
      if (!at || (before && day(before) === day(at))) return []
      const line = lines.get(day(at)) ?? make('div', { className: 'day soft' })
      lines.set(day(at), line)
      const now = new Date()
      const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
      line.textContent = day(at) === day(now.getTime()) ? 'Today' : day(at) === day(yesterday.getTime()) ? 'Yesterday'
        : new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', ...(new Date(at).getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
      return [line]
    },
  }
} })
