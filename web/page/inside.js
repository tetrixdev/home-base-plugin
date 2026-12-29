/** What a small page has: `home`. It stands in a locked frame, so all it can do is ask the page around it. */
{
  /** @type {Map<number, { done: (value: any) => void, fail: (error: Error) => void }>} */
  const waiting = new Map()
  let last = 0
  /** @type {(() => void)[]} */
  const followers = []
  const ask = (/** @type {string} */ what, /** @type {object} */ given) => new Promise((done, fail) => {
    waiting.set(++last, { done, fail })
    parent.postMessage({ home: what, id: last, ...given }, '*')
  })
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data) return
    if (data.changed) return followers.forEach((each) => each())
    const asked = waiting.get(data.id)
    waiting.delete(data.id)
    if (data.error) asked?.fail(new Error(data.error))
    else asked?.done(data.value)
  })
  // A locked frame may not send forms, and then browsers do not even tell the page. Enter in a field presses the button too.
  addEventListener('click', (event) => {
    const button = /** @type {any} */ (event.target instanceof Element ? event.target.closest('button, input[type=submit]') : null)
    if (!button?.form || button.type !== 'submit' || event.defaultPrevented) return
    event.preventDefault()
    if (button.form.reportValidity()) button.form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }))
  })
  const list = (/** @type {any} */ value) => Array.isArray(value) ? value : [value]
  Object.assign(window, { home: Object.freeze({
    /** Which databases this page has: 'own', 'shared' or both. @type {string[]} */
    reaches: JSON.parse(/** @type {HTMLElement} */ (document.currentScript).dataset.reaches ?? '[]'),
    /** { kind, part_of, id, where } gives the items, the oldest first. */
    items: (/** @type {any} */ { where, ...given } = {}) => ask('items', { where, given }),
    /** New ones, or with an id: only what is given changes. Only after a press. Gives their ids. */
    save: (/** @type {any} */ items, /** @type {any} */ { where } = {}) => ask('save', { where, items: list(items) }),
    /** With everything that is part of them. Only after a press. */
    remove: (/** @type {any} */ ids, /** @type {any} */ { where } = {}) => ask('remove', { where, ids: list(ids) }),
    /** Runs `draw` now, and each time something changed, here or by someone else. */
    follow(/** @type {() => any} */ draw) {
      let busy = false, again = false
      const run = async () => {
        if (busy) return void (again = true)
        busy = true
        try { do { again = false; await draw() } while (again) } catch (error) { console.error(error) } finally { busy = false }
      }
      followers.push(run)
      return run()
    },
  }) })
}
