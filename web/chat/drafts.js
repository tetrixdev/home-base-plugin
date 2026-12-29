/**
 * What the person typed and did not send yet, or sent without having heard that it arrived. Each
 * conversation has its own, under its own id, whatever is on the page. A new conversation is
 * 'new' until its first message is sent, and '' is what was typed before we knew where we are.
 */

/** id: made anew when it is sent (the one before is only for older versions), and goes along, so that sending it twice is still once. Two windows can begin with the same draft, so not earlier. next: put back while it was under way. folder, mode, model, team: chosen for a new conversation. @typedef {{ id: string, text: string, files: import('./files.js').ChatFile[], sent: boolean, group?: string, folder?: import('./folder.js').Folder, mode?: string, model?: { model: string, effort: string }, team?: boolean, next?: { text: string, files: import('./files.js').ChatFile[] } }} Draft */
Object.assign(window, { chatDrafts: (/** @type {{ newId: () => string, most: number, store: (key: string, draft: Draft | null) => void }} */ { newId, most, store }) => {
  /** @type {Map<string, Draft>} */
  const all = new Map()
  const blank = () => ({ id: newId(), text: '', files: [], sent: false })
  /** @param {string} key @returns {Draft} */
  function of(key) {
    let draft = all.get(key)
    if (!draft) all.set(key, draft = blank())
    return draft
  }
  /** @param {string} key */
  const some = (key) => { const draft = all.get(key); return Boolean(draft && (draft.text || draft.files.length || draft.next)) }
  /** A phone throws away pages in the background, so it is also kept outside this one. @param {string} key */
  function keep(key) {
    if (!some(key) && !all.get(key)?.folder && !all.get(key)?.mode && !all.get(key)?.model && !all.get(key)?.team) all.delete(key)
    if (key) store(key, all.get(key) ?? null)
  }
  /** Puts something before what is there, or after it. @param {string} key @param {string} text @param {Draft['files']} [files] @param {boolean} [after] */
  function give(key, text, files = [], after = false) {
    const draft = of(key)
    const to = draft.sent ? draft.next ??= { text: '', files: [] } : draft
    to.text = (after ? [to.text, text] : [text, to.text]).filter(Boolean).join('\n')
    to.files = [...to.files, ...files]
    keep(key)
  }
  /** Puts words in the text, with a space where one belongs. Gives where they end. @param {string} key @param {string} words @param {number} at */
  function insert(key, words, at) {
    const draft = of(key)
    if (draft.sent) { give(key, words); return 0 }
    const before = draft.text.slice(0, at)
    const after = draft.text.slice(at)
    const start = before + (/\S$/.test(before) ? ' ' : '') + words
    draft.text = start + (/^[\p{L}\p{N}(“"]/u.test(after) ? ' ' : '') + after
    keep(key)
    return start.length
  }
  /** All that is under one key goes to another. What was typed before we knew where we are comes last: it is the newest. @param {string} from @param {string} to */
  function move(from, to) {
    const old = all.get(from)
    all.delete(from)
    if (from) store(from, null)
    if (old?.folder) of(to).folder = old.folder
    if (old?.mode) of(to).mode = old.mode
    if (old?.model) of(to).model = old.model
    if (old?.team) of(to).team = true
    if (old) give(to, [old.text, old.next?.text].filter(Boolean).join('\n'), [...old.files, ...old.next?.files ?? []], !from)
  }
  /** The one that was sent with this id. @param {string} key @param {string} id */
  const sent = (key, id) => { const draft = all.get(key); return draft?.sent && draft.id === id ? draft : null }
  return {
    of, some, keep, give, insert, move,
    /** From before this page was opened. @param {Record<string, any>} stored */
    load(stored) {
      for (const [key, { conversation, ...draft }] of Object.entries(stored)) {
        // Until December 2026, the first message of a conversation stayed under 'new' while it was sent.
        const at = key === 'new' && draft.sent && conversation ? conversation : key
        const typed = all.get(at)
        all.set(at, { ...blank(), ...draft, sent: draft.sent && draft.text.length <= most })
        if (typed) give(at, typed.text, typed.files)
        if (at !== key) { store(key, null); keep(at) }
      }
    },
    /** It goes now. Gives the conversation, which is new when there was none. @param {string} key @param {string} [group] */
    send(key, group) {
      const to = key === 'new' ? newId() : key
      const draft = { ...of(key), id: newId(), sent: true, ...(group && { group }) }
      if (to !== key) { all.delete(key); store(key, null) }
      all.set(to, draft)
      keep(to)
      return to
    },
    /** Where something is typed and not sent. */
    typed: () => [...all.keys()].filter((key) => some(key) && !all.get(key)?.sent),
    /** Those of which we have not heard. */
    unheard: () => [...all].filter(([, { sent }]) => sent),
    /** The server has it. @param {string} key @param {string} id */
    said(key, id) {
      const draft = sent(key, id)
      if (!draft) return
      all.set(key, { ...blank(), ...draft.next })
      keep(key)
    },
    /** The server did not take it. @param {string} key @param {string} id */
    refused(key, id) {
      const draft = sent(key, id)
      if (!draft) return false
      const { next } = draft
      Object.assign(draft, { sent: false, next: undefined })
      give(key, next?.text ?? '', next?.files)
      return true
    },
    /** @param {string} key */
    drop(key) { all.delete(key); keep(key) },
  }
} })
