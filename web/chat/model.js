/**
 * How Claude works in this conversation: whether it asks first, which model answers and how hard it
 * thinks. The models come from Claude Code itself; what is chosen counts at once, and only here.
 */

/** @typedef {{ value: string, name: string, about: string, is: string, efforts: string[] }} Model */
/** @typedef {{ value: string, effort: string, name: string }} Chosen */
Object.assign(window, { chatModel: (/** @type {{ make: any, button: any, dialog: any, tell: (message: object) => void, shows: () => string | null, asks: (mode: string) => void }} */ { make, button, dialog, tell, shows, asks }) => {
  const chip = /** @type {any} */ (document.getElementById('model'))
  /** @type {Chosen} */
  let chosen = { value: '', effort: '', name: '' }
  /** @type {Record<string, string>} */
  const EFFORT = { default: 'As usual', low: 'Least', medium: 'Less', high: 'More', xhigh: 'Much', max: 'Most' }
  let mode = ''
  /** @type {Record<string, string>} */
  const MODE = { '': 'As in Claude', default: 'Asks first', auto: 'Auto', acceptEdits: 'Edits without asking', plan: 'Only plans', dontAsk: 'Only what is allowed', bypassPermissions: 'Never asks' }
  /** @type {[string, string, string][]} */
  const MODES = [['auto', 'Auto', 'Claude works on without asking you. Claude Code itself checks each step and holds back what looks dangerous, but it can miss something.'],
    ['default', 'Ask first', 'Claude asks you before it changes a file or runs a command, except for commands that only look.']]
  chip.onclick = () => tell({ type: 'models' })
  /** @param {string} name @param {string} value @param {boolean} checked @param {(Node | string)[]} words @param {() => void} pick */
  const choice = (name, value, checked, words, pick) => make('label', {}, make('input', { type: 'radio', name, value, checked, onchange: pick }), make('span', {}, ...words))
  return {
    /** @param {Chosen} now @param {string} asking @param {boolean} hidden */
    show(now, asking, hidden) {
      chosen = now
      mode = asking
      chip.hidden = hidden
      const words = MODE[mode] ?? mode
      chip.replaceChildren(make('span', {}, now.name), make('small', {}, words))
      chip.setAttribute('aria-label', `Model: ${now.name}. ${words}. Change`)
    },
    /** @param {Model[]} models */
    choose(models) {
      let { value, effort } = chosen
      // Nothing chosen and nothing known of what runs: then no mark is set.
      const pick = () => value && tell({ type: 'choose', conversation: shows(), model: value, effort })
      const efforts = make('fieldset')
      const drawEfforts = () => {
        const known = models.find((one) => one.value === value)?.efforts ?? []
        if (effort !== 'default' && !known.includes(effort)) effort = ''
        efforts.hidden = !known.length
        efforts.replaceChildren(make('legend', {}, 'How hard it thinks'), make('div', { className: 'efforts' },
          ...['default', ...known].map((one) => choice('effort', one, one === effort, [EFFORT[one] ?? one], () => { effort = one; pick() }))))
      }
      drawEfforts()
      const own = MODES.some(([one]) => one === mode) ? [] : [make('p', { className: 'soft' }, `Now: ${mode ? `${MODE[mode] ?? mode}, ` : ''}as you have set it in Claude itself.`)]
      const box = dialog(make('h1', {}, 'In this conversation'), make('fieldset', {}, make('legend', {}, 'Does Claude ask first?'), ...own,
        ...MODES.map(([value, name, about]) => choice('mode', value, value === mode, [name, make('small', {}, about)], () => asks(value))),
        make('p', { className: 'soft' }, 'Its helpers do the same. What Claude has asked already still waits for you.')),
      make('fieldset', {}, make('legend', {}, 'Which model answers'), ...(models.length ? [] : [make('p', { className: 'soft' }, 'Claude tells which models there are once it has started. Send a message first.')]),
        ...models.map((model) => choice('model', model.value, model.value === value, [model.name, make('small', {}, model.about)], () => {
          value = model.value
          drawEfforts()
          pick()
        }))), efforts, ...(models.length ? [make('p', { className: 'soft' }, 'Harder thinking takes longer and uses more of your subscription.')] : []), button('Done', () => box.close(), 'main'))
      box.classList.add('choices', 'corner')
    },
  }
} })
