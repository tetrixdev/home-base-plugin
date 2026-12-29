/**
 * What a program says it is doing, by the Program Status Protocol (OSC 7501): at rest, working,
 * waiting for an answer, done. Claude does this for a terminal that says it understands it.
 * https://www.superlogical.com/rex/docs/build/program-status
 */
export type Doing = 'unknown' | 'working' | 'blocked' | 'idle' | 'done' | 'error'

/** Our answer to the question whether we understand it: all there is, as the protocol says it. */
export const UNDERSTOOD = '\x1b]7501;?\x1b\\'
const STATES = new Set(['working', 'blocked', 'idle', 'done', 'error'])
const MAX_REPORT = 4096
const MAX_PARTS = 64

export class Status {
  doing: Doing = 'unknown'
  /** What it runs beside its own work, such as a command in the background. */
  #parts = new Set<string>()

  /** Null when it says nothing about the program as a whole. */
  report(body: string): Doing | null {
    if (body.length > MAX_REPORT) return null
    const pairs = Object.fromEntries(body.split(':').map((pair) => {
      const at = pair.indexOf('=')
      return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()]
    }))
    const { state = '', id, msg } = pairs
    if (state !== 'clear' && !STATES.has(state)) return null
    if (id !== undefined) {
      if (state !== 'working') this.#parts.delete(id)
      else if (this.#parts.size < MAX_PARTS) this.#parts.add(id)
      return null
    }
    if (state === 'clear') {
      this.#parts.clear()
      return this.doing = 'unknown'
    }
    // Claude itself is done, and says that something in the background is not. That can take for ever.
    if (state === 'working' && msg && this.#parts.size) return this.doing = 'done'
    return this.doing = state as Doing
  }
}
