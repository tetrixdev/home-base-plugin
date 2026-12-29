/**
 * Where a link may be shown. Kept apart because this choice may change.
 *
 * A link to an environment that was never set up may be shown anywhere, to Claude too: it leads
 * to something empty. After a reset it leads to whatever is already there, so then it is only
 * shown to a person at a terminal. That prevents accidents (a log file, a chat); it does not
 * stop a program that pretends to be a terminal.
 */
import type { Person } from './store.ts'

export function mayShowLink(person: Person): boolean {
  return person.setUpAt === null || Boolean(process.stdin.isTTY && process.stdout.isTTY)
}

export const terminalOnly = (command: string) =>
  `Run "${command}" yourself, in your own terminal.\n` +
  'It shows a link that gives access to everything already in this home base, so it is not shown to other programs.'
