/**
 * What Claude writes, Markdown with some HTML in it, as elements. Read into a document that runs
 * and loads nothing, and from there built anew with only what is listed here. Pictures become
 * links, so that opening a conversation asks nothing of the internet.
 */

/** @typedef {(text: string, finished: boolean, openLink: (url: string) => void, copy: (text: string) => void) => Node[]} Markdown */
Object.assign(window, { markdown: /** @type {Markdown} */ ((() => {
  /** Tag, and what may be set on it. @type {Record<string, string[]>} */
  const ALLOWED = { a: ['href'], ol: ['start'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'], details: ['open'], img: [] }
  for (const tag of ('p br hr h1 h2 h3 h4 h5 h6 ul li dl dt dd blockquote pre code kbd samp strong b em i u s del ins mark small sub sup ' +
    'table caption thead tbody tfoot tr div span section figure figcaption summary').split(' ')) ALLOWED[tag] = []
  /** Tags without a use here. What is in them stays. */
  const LET_GO = new Set('abbr address article aside big center cite dfn font footer header label main nav output q strike time tt var wbr'.split(' '))
  /** HTML itself lets these go without a closing tag. */
  const NEVER_CLOSED = new Set('br hr img wbr p li dt dd td th tr thead tbody tfoot'.split(' '))
  /** Beyond this the page shows the text as it was written. */
  const DEEPEST = 100
  /** Longer text than this is shown as it was written: some of it takes the library seconds. */
  const LONGEST = 200_000
  const escape = (/** @type {string} */ value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const known = (/** @type {string} */ tag) => Object.hasOwn(ALLOWED, tag) || LET_GO.has(tag)
  const colours = /** @type {any} */ (window).chatColours
  const { Marked } = /** @type {any} */ (window).marked
  const reader = new Marked({ gfm: true, async: false, renderer: {
    html: (/** @type {{ text: string, plain?: boolean }} */ { text, plain }) => plain ? escape(text) : text,
    checkbox: (/** @type {{ checked: boolean }} */ { checked }) => checked ? '☑ ' : '☐ ',
  } })
  /** Pieces of HTML that are shown as they were written: with another tag, or, once all is there, with one that is never closed. @param {any[]} tokens @param {boolean} finished */
  function markPlain(tokens, finished) {
    /** @type {{ tag: string, piece: { plain?: boolean } }[]} */
    const open = []
    reader.walkTokens(tokens, (/** @type {{ type: string, text: string, plain?: boolean }} */ piece) => {
      if (piece.type !== 'html') return
      for (const [whole, slash, name] of piece.text.matchAll(/<(\/?)([a-z][^\s/>]*)|<[!?]/gi)) {
        const tag = name?.toLowerCase() ?? ''
        if (!known(tag)) piece.plain = true
        else if (!slash) { if (!NEVER_CLOSED.has(tag)) open.push({ tag, piece }) }
        else {
          const i = open.findLastIndex((each) => each.tag === tag)
          if (i >= 0) open.splice(i, 1)
          else if (whole && !NEVER_CLOSED.has(tag)) piece.plain = true
        }
      }
    })
    if (finished) for (const { piece } of open) piece.plain = true
  }
  /** Not a tag yet, and perhaps never: waits for the rest. @param {string} text */
  function withoutHalfTag(text) {
    const half = /<\/?(?:([a-z][a-z\d]*)(?:\s[^<>]{0,300})?)?$/i.exec(text)
    return half && (!half[1] || known(half[1].toLowerCase()) || !/\s/.test(half[0])) ? text.slice(0, half.index) : text
  }

  return (text, finished, openLink, copy) => {
    /** @param {Node} node @param {number} deep @returns {(Node | string)[]} */
    const build = (node, deep) => {
      if (deep > DEEPEST) throw new Error('Nested too deep to draw')
      if (node.nodeType === Node.TEXT_NODE) return [node.nodeValue ?? '']
      if (!(node instanceof Element)) return []
      const tag = node.localName
      const children = () => [...node.childNodes].flatMap((child) => build(child, deep + 1))
      if (!Object.hasOwn(ALLOWED, tag)) return children()
      const address = node.getAttribute(tag === 'img' ? 'src' : 'href') ?? ''
      if (tag === 'img' || tag === 'a') {
        const content = tag === 'img' ? [node.getAttribute('alt') || 'picture'] : children()
        if (!/^https?:\/\//i.test(address)) return content
        const link = document.createElement('a')
        // Without an address on it: a middle click or a menu would open that before the person has seen it whole.
        link.title = address
        link.role = 'link'
        link.tabIndex = 0
        link.onclick = () => openLink(address)
        link.onkeydown = ({ key }) => { if (key === 'Enter') openLink(address) }
        link.append(...content)
        return [link]
      }
      const made = document.createElement(tag)
      for (const name of ALLOWED[tag] ?? []) {
        const value = node.getAttribute(name)
        if (value !== null && /^\d{0,4}$/.test(value)) made.setAttribute(name, value)
      }
      const language = tag === 'code' && node.parentElement?.localName === 'pre' && /^language-([\w+-]{1,20})$/.exec(node.className)?.[1]
      made.append(...(language ? colours(node.textContent ?? '', language) : children()))
      // On a narrow screen each row is a card, with the name of the column beside each value.
      if (tag === 'table') {
        const names = [...made.querySelectorAll('thead th')].map(({ textContent }) => textContent ?? '')
        if (names.length > 1 && !made.querySelector('[colspan], [rowspan]')) {
          made.className = 'named'
          for (const row of made.querySelectorAll('tbody tr')) [...row.children].forEach((cell, i) => cell.setAttribute('data-column', names[i] ?? ''))
        }
      }
      if (tag !== 'pre' && tag !== 'table') return [made]
      const box = document.createElement('div')
      box.className = tag === 'pre' ? 'code' : 'table'
      box.append(made)
      if (tag === 'pre') {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = 'Copy'
        button.onclick = () => copy(made.textContent?.replace(/\n$/, '') ?? '')
        box.append(button)
      }
      return [box]
    }
    if (text.length > LONGEST) throw new Error('Too long to draw')
    const tokens = reader.lexer(finished ? text : withoutHalfTag(text))
    markPlain(tokens, finished)
    const inert = new DOMParser().parseFromString(reader.parser(tokens), 'text/html')
    return [...inert.body.childNodes].flatMap((node) => build(node, 0)).filter((part) => typeof part !== 'string' || part.trim() || part === ' ')
      .map((part) => typeof part === 'string' ? document.createTextNode(part) : part)
  }
})()) })
