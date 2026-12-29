/**
 * Passkey questions we asked and are still waiting on, by their challenge.
 * Each is answered at most once. In memory: after a restart people simply try again.
 */
export type Pending =
  | { kind: 'setup'; linkHash: string }
  | { kind: 'confirm-add'; session: string }
  | { kind: 'add'; session: string }
  | { kind: 'confirm-link'; session: string }
  | { kind: 'join'; linkHash: string }
  | { kind: 'confirm-remove'; session: string; passkeyId: string }
  | { kind: 'confirm-act'; session: string; about: string }

type Kind = Pending['kind']
type Of<K extends Kind> = Extract<Pending, { kind: K }>

const TTL = 5 * 60_000
/** All of these take a link or a session to ask for. Questions for signing in are in login-questions.ts. */
const MAX_PER_KIND = 500

export class PendingChallenges {
  #kinds = new Map<Kind, Map<string, { entry: Pending; expires: number }>>()
  #now: () => number
  constructor(now: () => number) {
    this.#now = now
  }

  add(challenge: string, entry: Pending): void {
    let waiting = this.#kinds.get(entry.kind)
    if (!waiting) this.#kinds.set(entry.kind, (waiting = new Map()))
    // Oldest first: drop what expired, and make room when there are too many.
    for (const [key, { expires }] of waiting) {
      if (expires > this.#now() && waiting.size < MAX_PER_KIND) break
      waiting.delete(key)
    }
    waiting.set(challenge, { entry, expires: this.#now() + TTL })
  }

  /** Gives the entry back once, and only for the kind it was made for. */
  take<K extends Kind>(challenge: string, kind: K): Of<K> | null {
    const waiting = this.#kinds.get(kind)
    const found = waiting?.get(challenge)
    if (!waiting || !found) return null
    waiting.delete(challenge)
    return found.expires > this.#now() ? (found.entry as Of<K>) : null
  }
}
