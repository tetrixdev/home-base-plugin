/**
 * Colours in code: what is said about it, texts, numbers and the words of the language. Not a real
 * reading of each language, but five ways of writing that nearly all of them share, so it is small
 * and can be wrong in rare places. It only divides the text and never changes it.
 */
/** @typedef {(text: string, language: string) => (Node | string)[]} Colours */
Object.assign(window, { chatColours: /** @type {Colours} */ ((() => {
  const words = (/** @type {string} */ list) => new Set(list.split(' '))
  const BLOCK = '\\/\\*[^]*?(?:\\*\\/|$)'
  const DOUBLE = '"(?:\\\\[^]|[^"\\\\\\n])*"'
  const SINGLE = "'(?:\\\\[^]|[^'\\\\\\n])*'"
  const NUMBER = '(?<![\\w$])\\d[\\w.]*'
  const WORD = '[A-Za-z_$][\\w$]*'
  /** What is said about it, texts, numbers, words. @param {string} said @param {string} texts @param {string} list */
  const way = (said, texts, list, flags = 'g') => ({ pieces: new RegExp(`(${said})|(${texts})|(${NUMBER})|(${WORD})`, flags), words: words(list) })
  const WAYS = {
    c: way(`\\/\\/[^\\n]*|${BLOCK}`, `${DOUBLE}|${SINGLE}|\`(?:\\\\[^]|[^\`\\\\])*(?:\`|$)`,
      'abstract as async await bool boolean break byte case catch char class const constructor continue default defer delete do double else enum export extends false final finally float fn for from func function get go if impl implements import in instanceof int interface internal let long loop match mod mut namespace new nil null number object of override package private protected pub public readonly return self set short static string struct super switch this throw throws trait true try type typeof undefined unsigned use using val var virtual void when where while with yield'),
    hash: way('(?<!\\S)#[^\\n]*', `"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|${DOUBLE}|${SINGLE}`,
      'and as assert async await begin break case class continue def del do done elif else elsif end ensure esac except export false False fi finally for from function global if import in is lambda local module next nil None nonlocal not null or pass raise require rescue return self set sudo then true True try unless until when while with yield FROM RUN COPY ENV CMD ENTRYPOINT WORKDIR EXPOSE ARG USER'),
    sql: way(`--[^\\n]*|${BLOCK}`, `${SINGLE}|${DOUBLE}`,
      'add all alter and as asc begin between by case check commit constraint create cross default delete desc distinct drop else end exists foreign from full function group having if in index inner insert into is join key left like limit local not null offset on or order outer primary references returning right rollback select set table then true union unique update using values view when where while with'),
    markup: { pieces: new RegExp(`(<!--[^]*?(?:-->|$))|(${DOUBLE}|${SINGLE})|(?!)()|(<\\/?[A-Za-z][\\w:-]*|\\/?>)`, 'g'), words: null },
    diff: { pieces: /(^@@[^\n]*)|(^\+[^\n]*)|(^-[^\n]*)|(?!)()/gm, words: null },
  }
  /** @type {Record<string, keyof typeof WAYS>} */
  const OF = {}
  for (const [name, all] of Object.entries({
    c: 'js jsx ts tsx mjs cjs javascript typescript json json5 jsonc c h cpp c++ cs csharp java kotlin kt go rust rs php swift dart scala css scss less groovy zig proto graphql',
    hash: 'py python rb ruby sh bash zsh shell console fish yaml yml toml ini conf dockerfile docker make makefile perl pl r elixir ex nginx env powershell ps1 cmake hcl terraform tf',
    sql: 'sql mysql postgres postgresql sqlite plsql lua haskell hs ada', markup: 'html xml svg vue svelte xhtml', diff: 'diff patch',
  })) for (const each of all.split(' ')) OF[each] = /** @type {keyof typeof WAYS} */ (name)
  /** Longer code stays as it is: the worst of it takes time by its square, here 0.1 s. */
  const LONGEST = 20_000
  const NAMES = ['said', 'text', 'number', 'word']

  return (text, language) => {
    const name = Object.hasOwn(OF, language.toLowerCase()) && OF[language.toLowerCase()]
    if (!name || text.length > LONGEST) return [text]
    const { pieces, words } = WAYS[name]
    /** @type {(Node | string)[]} */
    const parts = []
    let at = 0
    for (const found of text.matchAll(pieces)) {
      const [whole, ...kinds] = found
      const kind = kinds.findIndex((each) => each !== undefined)
      if (!whole || (kind === 3 && words && !words.has(name === 'sql' ? whole.toLowerCase() : whole))) continue
      const part = document.createElement('span')
      part.className = `in-code ${NAMES[kind]}`
      part.textContent = whole
      parts.push(text.slice(at, found.index), part)
      at = found.index + whole.length
    }
    return [...parts, text.slice(at)]
  }
})()) })
