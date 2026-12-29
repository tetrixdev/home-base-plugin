/** The page with the keys: which there are, what each may do, and entering one. A key goes in here and never comes back. */
import { action, ask, confirmStep, day, make, messageLine, openDialog, show } from './app.js'

/** @typedef {{ about: string, to: string[], header: string, before: string, writes: boolean, runs: boolean, variable: string }} Limits */
/** @typedef {Limits & { name: string, changedAt: number, usedAt: number | null, usedFor: string | null, broken?: true }} Key */

/** @type {Record<string, { title: string, help: string, limits: Partial<Limits> }>} */
const KINDS = {
  hetzner: { title: 'Hetzner Cloud', help: 'In the Hetzner console: your project, Security, API tokens. Choose "Read" there: that limit holds whatever happens here.', limits: { to: ['api.hetzner.cloud'], variable: 'HCLOUD_TOKEN' } },
  github: { title: 'GitHub', help: 'On GitHub: Settings, Developer settings, Fine-grained tokens. Give it only what is needed.', limits: { to: ['api.github.com'], variable: 'GH_TOKEN' } },
  '': { title: 'Something else', help: '', limits: {} },
}
const button = (/** @type {string} */ label, /** @type {() => unknown} */ onclick, className = '') => make('button', { type: 'button', className, onclick }, label)

/** @param {Limits} limits */
function mayDo({ to, writes, runs, variable }) {
  return [...(to.length ? [`${writes ? 'Reads and changes' : 'Only reads'} at ${to.join(', ')}.`] : []), ...(runs ? [`Commands get it, as ${variable}.`] : [])].join(' ')
}

/** @param {any} me @param {{ name: string, about: string }} [wanted] What Claude asks for: only a proposal, the person decides. */
export async function keysScreen(me, wanted) {
  const { keys } = /** @type {{ keys: Key[] }} */ (await ask('keys'))
  const page = /** @type {HTMLElement} */ (document.getElementById('page'))
  page.className = ''
  if (wanted) return form(me, keys.find(({ name }) => name === wanted.name), wanted)
  page.replaceChildren(
    make('div', { className: 'row places' }, button('← Devices', () => show('devices'))),
    make('h1', {}, 'Keys'),
    make('p', {}, 'Claude can use these by name. Home base keeps them out of what Claude reads.'),
    keys.length ? make('ul', { className: 'devices' }, ...keys.map((key) => {
      const change = button('Change', () => form(me, key))
      change.setAttribute('aria-label', `Change ${key.name}`)
      return make('li', {}, make('div', {}, make('strong', {}, key.name), ...(key.about ? [`, ${key.about}`] : []),
        make('div', { className: 'soft' }, key.broken ? 'It cannot be read any more. Enter it again.' : mayDo(key)),
        make('div', { className: 'soft' }, key.usedAt ? `Last used on ${day(key.usedAt)}: ${key.usedFor}` : 'Not used yet.')), change)
    })) : make('p', { className: 'empty' }, 'No keys yet.'),
    make('div', { className: 'row' }, button('Add a key', () => form(me), 'main')),
    make('p', { className: 'soft hint' }, 'This prevents accidents. It does not stop a Claude that is tricked into reading a key: Claude works with your account. Did a key leak? Then replace it where you got it, and here.'))
  scrollTo(0, 0)
}

/** @param {any} me @param {Key} [old] @param {{ name: string, about: string }} [wanted] */
function form(me, old, wanted) {
  /** Back to where the question was. */
  const leave = () => show(wanted ? undefined : 'keys')
  const page = /** @type {HTMLElement} */ (document.getElementById('page'))
  const message = messageLine()
  const plain = { autocomplete: 'off', autocapitalize: 'off', spellcheck: false }
  /** Its name is only the label: read out with the help in it, it would be a whole sentence. */
  const field = (/** @type {string} */ label, /** @type {HTMLElement} */ input, /** @type {string[]} */ ...help) => {
    input.setAttribute('aria-label', label)
    if (help.length) input.setAttribute('aria-description', help.join(' '))
    return make('label', {}, label, input, ...help.map((text) => make('span', { className: 'soft' }, text)))
  }
  const kind = make('select', {}, ...Object.entries(KINDS).map(([value, { title }]) => make('option', { value }, title)))
  const name = make('input', { ...plain, maxLength: 40, value: old?.name ?? wanted?.name ?? '' })
  const value = make('textarea', { ...plain, className: 'key', rows: 2 })
  const about = make('input', { ...plain, maxLength: 200, value: old?.about ?? wanted?.about ?? '' })
  const to = make('input', { ...plain, inputMode: 'url' })
  const header = make('input', { ...plain })
  const before = make('input', { ...plain })
  const variable = make('input', { ...plain })
  const writes = make('input', { type: 'checkbox' })
  const runs = make('input', { type: 'checkbox' })
  const help = make('p', { className: 'soft' })
  const more = make('details', {}, make('summary', {}, 'Where and how it is used'),
    field('Addresses it may go to', to, 'Such as api.example.org. More than one: with a space between them. None: only for commands.'),
    field('Header', header), field('Before the key', before),
    field('Variable for commands', variable))
  const fill = (/** @type {Partial<Limits>} */ limits) => {
    to.value = (limits.to ?? []).join(' ')
    header.value = limits.header ?? 'Authorization'
    before.value = limits.before ?? 'Bearer '
    variable.value = limits.variable ?? ''
    writes.checked = limits.writes ?? false
    runs.checked = limits.runs ?? false
  }
  const choose = () => {
    const chosen = KINDS[kind.value]
    fill(chosen?.limits ?? {})
    help.textContent = chosen?.help ?? ''
    if (!name.value || name.value in KINDS) name.value = kind.value
    more.open = !kind.value
  }
  kind.onchange = choose
  if (wanted) kind.value = wanted.name in KINDS ? wanted.name : ''
  if (old) { fill(old); name.readOnly = true } else choose()
  const save = action(old ? 'Save the change' : 'Save', message, async () => {
    const body = {
      name: name.value.trim(), value: value.value,
      limits: { about: about.value, to: to.value.split(/[\s,]+/).filter(Boolean), header: header.value, before: before.value, writes: writes.checked, runs: runs.checked, variable: variable.value },
    }
    const steps = make('div', {})
    confirmStep(me, steps, 'Confirm', { change: 'act', path: 'keys/save', body }, async () => { dialog.close(); await leave() },
      make('p', {}, mayDo(body.limits) || 'It has no use yet: give an address, or allow commands.'))
    const dialog = openDialog(`${old ? 'Change' : 'Save'} ${body.name || 'this key'}?`, steps)
  })
  page.replaceChildren(
    make('h1', {}, old ? old.name : 'Add a key'),
    ...(old ? [] : [field('For', kind), help]),
    ...(old ? [] : [field('Name', name, 'Claude uses this name.')]),
    field(old ? 'New key' : 'Key', value, old ? 'Leave empty to keep the one there is.' : 'Only the key itself. Words around it, such as an address in it, would be hidden from Claude everywhere.'),
    field('What you use it for', about),
    make('label', { className: 'check' }, writes, 'It may also change things, not only read'),
    make('label', { className: 'check' }, runs, 'Commands may have it. They can do anything with it, and in a conversation on auto nobody asks you first'),
    more, message,
    make('div', { className: 'row' }, save, button('Back', leave), ...(old ? [button('Delete', () => deleteDialog(me, old))] : [])))
  scrollTo(0, 0)
}

/** @param {any} me @param {Key} key */
function deleteDialog(me, key) {
  const steps = make('div', {})
  confirmStep(me, steps, 'Confirm and delete', { change: 'act', path: 'keys/delete', body: { name: key.name } }, async () => { dialog.close(); await show('keys') },
    make('p', {}, 'Claude can no longer use it. To really end the key, delete it also where you got it: older backups still hold it.'))
  const dialog = openDialog(`Delete ${key.name}?`, steps)
}
