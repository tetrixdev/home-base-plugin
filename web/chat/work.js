/**
 * The bar above the text box: helpers and commands that run now. The server tells the whole list
 * each time, so what has ended cannot stay in it: a helper that is done is told for a while with its result.
 */

/** @typedef {{ id: string, kind: 'helper' | 'command' | 'timer', title: string, role?: string, now: string | number, lasts: number, over?: 'done' | 'failed' | 'stopped', result?: string }} Work */
/** The name of a kind of helper, for a person. */
Object.assign(window, { chatRole: (/** @type {string} */ role) => role && `${role[0]?.toUpperCase()}${role.slice(1).replaceAll('-', ' ')}` })
Object.assign(window, { chatWork: (/** @type {{ make: any, button: any, dialog: any, end: (id: string) => void }} */ { make, button, dialog, end }) => {
  const bar = /** @type {HTMLDetailsElement} */ (document.getElementById('work'))
  const { chatRole } = /** @type {any} */ (window)
  const named = (/** @type {Work} */ { role = '', title }) => role ? `${chatRole(role)}: ${title}` : title
  const [summary, list] = /** @type {any} */ (bar.children)
  /** @type {{ clock: any, from: number }[]} */
  let clocks = []
  const time = (/** @type {number} */ ms) => {
    const seconds = Math.floor(ms / 1000)
    const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, String(seconds % 60).padStart(2, '0')]
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
  }
  const tick = () => { for (const { clock, from } of clocks) clock.textContent = time(Date.now() - from) }
  setInterval(tick, 1000)
  const when = (/** @type {number} */ at) => new Date(at).toLocaleString(undefined, { ...(at - Date.now() > 12 * 3600_000 && { weekday: 'short' }), hour: '2-digit', minute: '2-digit' })
  /** Planned for later. Only Claude can take it away. @param {Work} work */
  const planned = ({ title, now }) => make('li', {}, make('div', {}, make('span', {}, title || 'Timer'), make('small', { className: 'soft' }, `${now ? `Next at ${when(Number(now))}` : 'Later'}. To cancel it, ask Claude`)))
  /** @param {Work} work */
  function sure({ id, kind, title }) {
    const box = dialog(make('h1', {}, `End this ${kind}?`), make('p', {}, title), make('p', { className: 'soft' }, 'What it has done so far stays.'),
      make('div', { className: 'row' }, button('End it', () => { box.close(); end(id) }, 'main'), button('Cancel', () => box.close())))
  }
  const OVER = { done: 'Done', failed: 'Failed', stopped: 'Ended' }
  /** @param {Work} work */
  const done = ({ title, role = '', over = 'done', result = '' }) => make('li', { className: over }, make('div', {}, make('span', {}, role ? `${chatRole(role)}: ${title}` : title), make('small', { className: 'soft' }, `${OVER[over]}${result ? `: ${result.split('\n')[0]}` : ''}`)),
    ...(result ? [button('Read', () => { const box = dialog(make('h1', {}, title), make('div', { className: 'result' }, result), button('Close', () => box.close(), 'main')) })] : []))
  let drawn = ''
  return { sure, show(/** @type {Work[]} */ all) {
    const now = JSON.stringify(all.map(({ lasts: _, ...one }) => one))
    if (now === drawn) return
    drawn = now
    bar.hidden = !all.length
    const working_ = all.filter(({ over }) => !over)
    const over = all.length - working_.length
    const count = (/** @type {Work['kind']} */ kind, /** @type {string} */ one) => {
      const n = working_.filter((each) => each.kind === kind).length
      return n ? [`${n} ${one}${n > 1 ? 's' : ''}`] : []
    }
    const chip = (/** @type {string} */ words, kind = '') => make('span', { className: `chip ${kind}` }, ...(kind === 'busy' ? [make('i', { className: 'mark busy' })] : []), words)
    const ended = all.some((one) => one.over && one.over !== 'done')
    summary.replaceChildren(...[...count('helper', 'helper'), ...count('command', 'command')].map((words) => chip(`${words} at work`, 'busy')),
      ...count('timer', 'timer').map((words) => chip(`${words} set`)), ...(over ? [chip(`${over} ${ended ? 'ended' : 'done'}`)] : []))
    clocks = []
    list.replaceChildren(...all.map((work) => {
      if (work.kind === 'timer') return planned(work)
      if (work.over) return done(work)
      const clock = make('time')
      clocks.push({ clock, from: Date.now() - work.lasts })
      const stop = button('End', () => sure(work))
      stop.setAttribute('aria-label', `End ${work.title}`)
      return make('li', {}, make('div', {}, make('span', {}, named(work) || (work.kind === 'helper' ? 'Helper' : 'Command')), make('small', { className: 'soft' }, work.now || (work.kind === 'helper' ? 'Helper' : 'Command in the background'))), clock, stop)
    }))
    tick()
  } }
} })
