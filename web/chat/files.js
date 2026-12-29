/**
 * Files and pictures in the chat: attaching them, a row of them above the text box, and how they
 * look in the conversation. Sending and getting them is done by the page around us (web/files.js),
 * because this frame has no network. What is in a file never becomes part of this page: text is
 * set as text, and HTML is shown in a frame that runs and loads nothing.
 */

/** picture: there is a smaller copy to show. key: it is not at the server yet, and has no id. @typedef {{ id: string, name: string, type: string, size: number, picture?: true, key?: string }} ChatFile */
/** @typedef {{ attached: (at?: string) => ChatFile[], busy: () => boolean, move: (from: string, to: string) => void, set: (files: ChatFile[], place?: string) => void, card: (file: ChatFile) => Node, whole: (id: string) => Promise<ArrayBuffer>, handed: (item: { path: string, state: string, why?: string, files?: ChatFile[] }) => Node }} Files */
/** One in the row. `made`: the server has it. @typedef {{ key: string, place: string, name: string, size: number, part: number, why?: string, url?: string, made?: ChatFile }} Attached */

{
  const MAX_FILES = 20
  /** Claude refuses larger ones in a conversation with many pictures. */
  const VIEW_EDGE = 2000
  const VIEW_SIZE = 1024 * 1024
  /** The most that is shown of a text or a table. */
  const MAX_TEXT = 200_000
  const MAX_ROWS = 500
  /** What the server gives for a preview. */
  const START = 1024 * 1024
  /** Kinds that every browser can show, for a picture without a smaller copy. */
  const PICTURES = /** @type {Record<string, string>} */ ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' })
  const LARGEST = 10 * 1024 * 1024
  const LARGEST_PDF = 100 * 1024 * 1024

  const around = (/** @type {object} */ message) => parent.postMessage(message, '*')
  /** @param {string} tag @param {Record<string, any>} [properties] @param {...(Node | string)} children @returns {any} */
  function make(tag, properties = {}, ...children) {
    const element = Object.assign(document.createElement(tag), properties)
    element.append(...children)
    return element
  }
  const inWords = (/** @type {number} */ size) => size < 1000 ? `${size} bytes` : size < 1e6 ? `${Math.ceil(size / 1000)} KB` : `${(size / 1e6).toFixed(1)} MB`
  const ending = (/** @type {string} */ name) => /\.([\p{L}\p{N}]{1,8})$/u.exec(name)?.[1]?.toLowerCase() ?? ''

  // --- what the page around us gets for us ---

  /** @type {Map<string, { promise: Promise<ArrayBuffer>, resolve(bytes: ArrayBuffer): void, reject(error: Error): void }>} */
  const asked = new Map()
  /** @param {'view' | 'start' | 'whole'} what @param {string} id @returns {Promise<ArrayBuffer>} */
  function get(what, id) {
    const name = `${what} ${id}`
    let one = asked.get(name)
    if (!one) {
      asked.set(name, one = Promise.withResolvers())
      around({ file: what, id })
    }
    return one.promise
  }
  /** Kept, because a message is drawn anew each time something about it changes. @type {Map<string, Promise<string>>} */
  const views = new Map()
  const isPicture = (/** @type {ChatFile} */ { name, size, picture }) => picture || (size <= LARGEST && Object.hasOwn(PICTURES, ending(name)))
  /** @param {ChatFile} file */
  function viewOf({ id, name, picture }) {
    let one = views.get(id)
    if (!one) {
      views.set(id, one = get(picture ? 'view' : 'whole', id).then((bytes) => URL.createObjectURL(new Blob([bytes], { type: picture ? 'image/jpeg' : PICTURES[ending(name)] ?? '' }))))
      one.catch(() => views.delete(id))
    }
    return one
  }

  /** A smaller copy as JPEG. Null: this browser cannot show it as a picture, so it is a file like any other. @param {File} file @returns {Promise<Blob | null>} */
  async function smaller(file) {
    if (!file.type.startsWith('image/')) return null
    const bitmap = await createImageBitmap(file).catch(() => null)
    if (!bitmap) return null
    const canvas = document.createElement('canvas')
    const paint = canvas.getContext('2d')
    for (let edge = VIEW_EDGE, quality = 0.88; paint && edge > 200; edge *= 0.8, quality = 0.75) {
      const by = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * by))
      canvas.height = Math.max(1, Math.round(bitmap.height * by))
      // JPEG has no see-through.
      paint.fillStyle = '#fff'
      paint.fillRect(0, 0, canvas.width, canvas.height)
      paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const view = await new Promise((then) => canvas.toBlob(then, 'image/jpeg', quality))
      if (view && view.size <= VIEW_SIZE) return view
    }
    return null
  }

  // --- in the conversation ---

  /** @param {ChatFile} file */
  function card(file) {
    const plain = () => make('button', { type: 'button', className: 'file', onclick: () => look(file) }, make('b', {}, ending(file.name) || 'file'),
      make('span', {}, make('span', {}, file.name), make('span', { className: 'soft' }, inWords(file.size))))
    if (isPicture(file)) {
      // It says that it is a picture, but is none.
      const image = make('img', { alt: '', onerror: () => box.replaceWith(plain()) })
      const box = make('button', { type: 'button', className: 'picture', onclick: () => look(file) }, image)
      box.setAttribute('aria-label', `Picture ${file.name}`)
      viewOf(file).then((url) => { image.src = url }, () => box.replaceWith(plain()))
      return box
    }
    return plain()
  }
  /** What Claude hands over: always with where it came from, so that nobody takes one for another. @param {{ path: string, state: string, why?: string, files?: ChatFile[] }} item */
  function handed({ path, state, why, files = [] }) {
    return make('div', { className: `handed ${state}` }, ...(files.length ? files.map(card) : [make('p', {}, state === 'copying' ? 'Claude hands over a file…' : `Claude wanted to hand over a file. ${why ?? ''}`)]),
      make('p', { className: 'soft' }, `From ${path}`))
  }
  /** Who waits for a download to be there. @type {Map<string, (why?: string) => void>} */
  const saving = new Map()
  /** @param {ChatFile} file */
  function look(file) {
    if (document.querySelector('dialog')) return
    const inside = make('div', { className: 'inside' }, 'Loading…')
    const message = make('p', { className: 'message', role: 'status' })
    const save = make('button', { type: 'button', className: 'main' }, 'Download')
    const box = make('dialog', { className: 'preview' }, make('h1', {}, file.name), make('p', { className: 'soft' }, inWords(file.size)), inside, message,
      make('div', { className: 'row' }, save, make('button', { type: 'button', onclick: () => box.close() }, 'Close')))
    box.onclose = () => box.remove()
    save.onclick = () => {
      save.disabled = true
      message.textContent = ''
      saving.set(file.id, (why = '') => {
        save.disabled = false
        message.textContent = why
      })
      around({ file: 'save', id: file.id, name: file.name })
    }
    document.body.append(box)
    box.showModal()
    const show = isPicture(file) ? viewOf(file).then((src) => make('img', { alt: file.name, src, onerror: () => inside.replaceChildren(none()) })) : get('start', file.id).then((bytes) => preview(file, new Uint8Array(bytes)))
    show.then((element) => inside.replaceChildren(element), (error) => inside.replaceChildren(error.message))
  }

  const none = () => make('p', { className: 'soft' }, 'There is no preview for this kind of file.')
  /** By what is in it, not by what it says it is. @param {ChatFile} file @param {Uint8Array} bytes @returns {Node} */
  function preview({ id, name, size }, bytes) {
    const start = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
    if (start.startsWith('%PDF-')) return pdf(id, name, size)
    let words = ''
    try {
      if (bytes.includes(0)) throw new Error()
      // The last letter may be cut in two.
      words = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true })
    } catch {
      // Something may stand before it. In a readable text these are just words.
      return start.includes('%PDF-') ? pdf(id, name, size) : none()
    }
    const kind = ending(name)
    if (size <= START && ['html', 'htm', 'svg'].includes(kind)) {
      // Nothing is allowed in it: no scripts, no forms, no way out. The rules of this page hold in it as well, so it loads nothing.
      const frame = make('iframe', { title: name })
      frame.setAttribute('sandbox', '')
      frame.srcdoc = words
      return frame
    }
    const shown = words.slice(0, MAX_TEXT)
    const cut = size > START || shown.length < words.length
    const note = (/** @type {boolean} */ needed) => needed ? [make('p', { className: 'soft' }, 'This is the first part.')] : []
    if (kind !== 'csv' && kind !== 'tsv') return make('div', {}, make('pre', {}, shown), ...note(cut))
    const { rows: [head = [], ...rows], more } = table(shown, kind === 'tsv' ? '\t' : separator(shown))
    const line = (/** @type {string} */ tag, /** @type {string[]} */ cells) => make('tr', {}, ...cells.map((cell) => make(tag, {}, cell)))
    return make('div', {}, make('table', {}, make('thead', {}, line('th', head)), make('tbody', {}, ...rows.map((row) => line('td', row)))), ...note(cut || more))
  }
  /** In a frame of its own, which can reach nothing (web/pdf). @param {string} id @param {string} name @param {number} size */
  function pdf(id, name, size) {
    if (size > LARGEST_PDF) return make('p', { className: 'soft' }, 'This is too large to show here. Download it to open it.')
    const frame = make('iframe', { title: name, src: '../pdf/' })
    frame.setAttribute('sandbox', 'allow-scripts')
    const ready = (/** @type {MessageEvent} */ { source, data }) => {
      if (!frame.isConnected) return removeEventListener('message', ready)
      if (source !== frame.contentWindow || data?.ready !== 'pdf') return
      removeEventListener('message', ready)
      get('whole', id).then((bytes) => frame.contentWindow?.postMessage({ pdf: bytes }, '*', [bytes]), (error) => frame.replaceWith(error.message))
    }
    addEventListener('message', ready)
    return frame
  }
  /** Excel writes a semicolon in countries with a decimal comma. @param {string} words */
  function separator(words) {
    const count = (/** @type {string} */ sign) => (words.split('\n', 1)[0] ?? '').split(sign).length
    return [',', ';', '\t'].reduce((best, sign) => count(sign) > count(best) ? sign : best)
  }
  /** @param {string} words @param {string} between */
  function table(words, between) {
    /** @type {string[][]} */
    const rows = []
    /** @type {string[]} */
    let row = []
    let cell = ''
    let quoted = false
    for (let i = 0; i < words.length; i++) {
      const letter = words[i]
      if (quoted) {
        if (letter !== '"') cell += letter
        else if (words[i + 1] === '"') { cell += '"'; i++ }
        else quoted = false
      } else if (letter === '"' && !cell) quoted = true
      else if (letter === between) { row.push(cell); cell = '' }
      else if (letter === '\n') {
        rows.push([...row, cell.replace(/\r$/, '')])
        row = []
        cell = ''
        if (rows.length > MAX_ROWS) return { rows, more: true }
      } else cell += letter
    }
    if (cell || row.length) rows.push([...row, cell])
    return { rows, more: false }
  }

  // --- above the box ---

  /** @param {HTMLElement} row @param {(at?: string) => void} changed @returns {Files} */
  function chatFiles(row, changed) {
    /** Also those of other conversations that are still on their way. @type {Attached[]} */
    let all = []
    /** The conversation whose box is shown. */
    let place = ''
    const here = () => all.filter((one) => one.place === place)
    const text = /** @type {HTMLTextAreaElement} */ (document.getElementById('text'))
    const say = /** @type {HTMLElement} */ (document.getElementById('say'))
    /** While a message is on its way, what goes with it stays as it is. */
    const closed = () => text.readOnly || say.hidden

    function draw() {
      row.hidden = !here().length
      row.replaceChildren(...here().map((one) => {
        const { name, size, part, why, made, url } = one
        const image = make('img', { alt: '' })
        if (url) image.src = url
        else if (made?.picture) viewOf(made).then((src) => { image.src = src }, () => {})
        const remove = make('button', { type: 'button', onclick: () => take(one) }, '✕')
        remove.setAttribute('aria-label', `Remove ${name}`)
        const bar = make('progress', { value: part })
        bar.setAttribute('aria-label', `Sending ${name}`)
        return make('div', { className: `attached${why ? ' failed' : ''}` }, url || made?.picture ? image : make('b', {}, ending(name) || 'file'),
          make('span', {}, make('span', {}, name), why ? make('span', { className: 'why' }, why) : made ? make('span', { className: 'soft' }, inWords(size)) : bar), remove)
      }))
    }
    /** @param {Attached} one */
    function take(one) {
      if (closed()) return
      around(one.made ? { file: 'drop', id: one.made.id } : { file: 'stop', key: one.key })
      forget(one)
      draw()
      changed()
    }
    /** @param {Attached} one */
    function forget(one) {
      if (one.url) URL.revokeObjectURL(one.url)
      all = all.filter((each) => each !== one)
    }
    /** @param {Iterable<File>} files */
    async function add(files) {
      if (closed()) return
      const news = [...files].map((file) => ({ file, one: /** @type {Attached} */ ({ key: `${Date.now()}-${Math.random()}`, place, name: file.name, size: file.size, part: 0 }) }))
      const room = Math.max(0, MAX_FILES - here().length)
      for (const { one } of news.slice(room)) one.why = `The most is ${MAX_FILES} files in one message.`
      all.push(...news.map(({ one }) => one))
      draw()
      changed()
      // One after another: a phone has little memory for pictures.
      for (const { file, one } of news.slice(0, room)) {
        const view = await smaller(file)
        if (!all.includes(one)) continue
        if (view) one.url = URL.createObjectURL(view)
        draw()
        around({ file: 'send', key: one.key, what: file, view })
      }
    }

    addEventListener('message', ({ source, data }) => {
      if (source !== parent || !data || typeof data.file !== 'string') return
      if (data.file === 'got') {
        const name = `${data.what} ${data.id}`
        const one = asked.get(name)
        asked.delete(name)
        return data.bytes ? one?.resolve(data.bytes) : one?.reject(new Error(data.why))
      }
      if (data.file === 'saved') return saving.get(data.id)?.(data.why)
      const one = all.find(({ key }) => key === data.key)
      // Taken away just before it was there.
      if (!one) return data.made && around({ file: 'drop', id: data.made.id })
      if (data.file === 'sent') {
        one.part = data.part
        const bar = [...row.children][here().indexOf(one)]?.querySelector('progress')
        if (bar) bar.value = one.part
        return
      }
      if (data.file === 'failed') one.why = data.why
      if (data.file === 'ready') Object.assign(one, { made: data.made })
      draw()
      changed(one.place)
    })

    // --- ways to attach ---

    const chooser = (/** @type {object} */ more) => {
      const input = make('input', { type: 'file', hidden: true, ...more, onchange: () => { void add([...input.files]); input.value = '' } })
      return input
    }
    const any = chooser({ multiple: true })
    const camera = chooser({ accept: 'image/*' })
    camera.setAttribute('capture', 'environment')
    const attach = make('button', { type: 'button', id: 'attach' })
    attach.setAttribute('aria-label', 'Attach a file or picture')
    attach.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"/></svg>'
    attach.onclick = () => {
      if (!matchMedia('(pointer: coarse)').matches) return any.click()
      if (document.querySelector('dialog')) return
      const by = (/** @type {string} */ label, /** @type {any} */ input) => make('button', { type: 'button', onclick: () => { box.close(); input?.click() } }, label)
      const box = make('dialog', { className: 'choices' }, by('Take a picture', camera), by('Photos or files', any), by('Cancel', null))
      box.onclose = () => box.remove()
      document.body.append(box)
      box.showModal()
    }
    say.querySelector('textarea')?.before(attach)
    say.append(any, camera)
    document.addEventListener('paste', (event) => {
      const { files = [], types = [] } = event.clipboardData ?? {}
      // A piece of a document or a table comes as text, with a picture of it as well: then it is the text.
      if (!files.length || types.includes('text/plain')) return
      event.preventDefault()
      void add(files)
    })
    const over = (/** @type {DragEvent} */ event) => {
      if (!event.dataTransfer?.types.includes('Files')) return false
      event.preventDefault()
      return true
    }
    addEventListener('dragover', (event) => { if (over(event)) document.body.classList.add('dropping') })
    addEventListener('dragleave', (event) => { if (!event.relatedTarget) document.body.classList.remove('dropping') })
    addEventListener('drop', (event) => {
      document.body.classList.remove('dropping')
      if (over(event)) void add(event.dataTransfer?.files ?? [])
    })

    return {
      // With those that are not there yet, so that after a reload they are missed and not forgotten.
      attached: (at = place) => all.filter((one) => one.place === at).map(({ made, key, name, size }) => made ?? { id: '', key, name, type: '', size }),
      // One that failed counts too: the message does not go without it before the person has seen that.
      busy: () => here().some(({ made }) => !made),
      /** What was under one conversation goes to another. @param {string} from @param {string} to */
      move(from, to) {
        for (const one of all) if (one.place === from) one.place = to
        if (place === from) place = to
      },
      set(files, now = place) {
        place = now
        const mine = files.map((made) => here().find((one) => made.id ? one.made?.id === made.id : one.key === made.key)
          ?? /** @type {Attached} */ ({ key: made.id || made.key, place, name: made.name, size: made.size, part: 1, ...(made.id ? { made } : { why: 'This did not arrive. Attach it again.' }) }))
        // On their way, or failed.
        const more = here().filter((one) => !mine.includes(one) && !one.made)
        for (const one of here()) if (!mine.includes(one) && !more.includes(one)) forget(one)
        all = [...all.filter((one) => one.place !== place), ...mine, ...more]
        draw()
      },
      card,
      handed,
      /** All of a file, each time anew. @param {string} id */
      whole: (id) => get('whole', id).finally(() => asked.delete(`whole ${id}`)),
    }
  }
  Object.assign(window, { chatFiles })
}
