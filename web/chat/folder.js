/** Where Claude works in a new conversation. The server says which folders there are; here only what the person picks. */

/** @typedef {{ path: string, name: string }} Folder */
Object.assign(window, { chatFolder: (/** @type {{ make: any, button: any, dialog: any, tell: (message: object) => void, chosen: (folder: Folder) => void }} */ { make, button, dialog, tell, chosen }) => {
  /** @type {any} */
  let box = null
  /** @type {any} */
  let answer = null
  return {
    ask: () => tell({ type: 'folders' }),
    /** The ones used last, the usual one first. @param {Folder[]} folders */
    choose(folders) {
      const input = make('input', { id: 'folder', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, placeholder: '~/', enterKeyHint: 'go' })
      const use = () => { if (input.value.trim()) tell({ type: 'folder', path: input.value }) }
      input.onkeydown = (/** @type {KeyboardEvent} */ event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); use() } }
      answer = make('div', { role: 'status' })
      box = dialog(make('h1', {}, 'Where Claude works'), make('p', { className: 'soft' }, 'In this new conversation. What is in a folder can tell Claude what to do and start programs, so choose only one of which you know what is in it.'),
        make('ul', {}, ...folders.map(({ path, name }) => make('li', {}, button(name, () => tell({ type: 'folder', path }))))),
        make('label', { htmlFor: 'folder' }, 'Another folder'), input, answer,
        make('div', { className: 'row' }, button('Use this folder', use, 'main'), button('Cancel', () => box.close())))
    },
    /** make: it is not there, but could be made. @param {{ folder?: Folder, why?: string, make?: string }} told */
    told({ folder, why, make: missing }) {
      if (folder) {
        chosen(folder)
        return box?.close()
      }
      answer?.replaceChildren(make('p', {}, why), ...(missing ? [button('Make it', () => tell({ type: 'folder', path: missing, make: true }))] : []))
    },
  }
} })
