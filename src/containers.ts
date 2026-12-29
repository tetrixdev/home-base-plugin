/**
 * Containers for other people on this server: the wish for it, and what home base says to the part that root runs.
 * Home base has no rights there. It runs as the account of the person's Claude, so whatever it may, Claude may too:
 * nothing here gives Claude more than its own tools (containers/mcp) do. See docs/containers.md.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { place, root } from './packages.ts'
import { Problem } from './problems.ts'
import { address, managed, readAddress } from './settings.ts'
import type { Store } from './store.ts'

const WISH = 'setting:containers'
/** Only for the tests to change. */
export const PLACE = { settings: '/etc/home-base-containers', socket: '/run/hbc/helper.sock', shared: '/srv/home-base-shared', files: join(root, 'containers') }

/** The name under which everyone gets an address, such as "people.example.org", or null. */
export const wish = (store: Store): string | null => store.note(WISH)
const read = (name: string) => { try { return readFileSync(join(PLACE.settings, name), 'utf8').trim() } catch { return null } }
/** The name of home base that root knows, or null when it is not switched on. A second home base, to try something, has nothing to do with it. */
export const switchedOn = (): string | null => place === null ? read('home') : null
/** Root asks the home base in the folder that it was switched on from. After `install --move` that is not this one any more. */
export const movedFrom = (): string | null => { const folder = read('folder'); return folder !== null && folder !== root.replace(/\/$/, '') ? folder : null }
/** Switching on the shared data was cut off before the owner was let in. Until then nobody can use it, also not what was there. */
export const sharedHalfway = (): boolean => place === null && existsSync(PLACE.shared) && !existsSync(join(PLACE.shared, 'login'))
export const knownPeople = (): string | null => read('base')
/** Approving with one passkey would end when that one is lost, so there are always two. */
export const PASSKEYS = 2

export function setWish(store: Store, typed: string | null): void {
  if (typed === null) return store.deleteNote(WISH)
  if (place !== null) throw new Problem('This is a second home base, to try something. Containers for other people belong to the ordinary one of this account.')
  // The files for a container do not have this part, so there it stops here too.
  if (managed(store) || !existsSync(PLACE.files)) throw new Problem('This home base was set up for you by a server. Containers for other people belong on that server, not in here.')
  const origin = address(store)
  if (!origin) throw new Problem('Containers for other people need an address for home base first: ./home-base install https://home.example.org')
  const name = new URL(readAddress(typed)).hostname
  clash(name, origin)
  store.setNote(WISH, name)
}
/** A page of somebody else, under our own name, could ask for our passkeys and set our cookies. */
export function clash(people: string | null, origin: string | null): void {
  if (!people || !origin) return
  const home = new URL(origin).hostname
  if (`.${people}`.endsWith(`.${home}`) || `.${home}`.endsWith(`.${people}`))
    throw new Problem(`People's addresses (${people}) may not be under the name of home base (${home}), nor the other way round. Use two names beside each other, such as people.example.org and home.example.org`)
}
/** What root has to run. Everything it needs to know is typed by the person: root takes nothing from our data. */
export const command = (people: string, origin: string): string => {
  const script = join(PLACE.files, 'install.sh')
  return `sudo ${/^[\w./-]+$/.test(script) ? script : `'${script.replaceAll("'", `'\\''`)}'`} ${people} ${new URL(origin).hostname}`
}
/** Whether this account becomes root without anyone typing something. Then its Claude does too. */
export const freeRoot = (): boolean => spawnSync('sudo', ['-n', 'true'], { stdio: 'ignore', timeout: 5000 }).status === 0

/** Tells the helper that a passkey is gone here. False: it did not answer, so that passkey can still approve. */
export async function forget(credentialIds: string[]): Promise<boolean> {
  if (switchedOn() === null) return true
  const answers = await Promise.all(credentialIds.map((id) => ask({ do: 'forget', id })))
  return answers.every((answer) => answer !== null && 'ok' in answer)
}
export const STILL_APPROVES = 'That passkey can still approve things for the containers, because that part does not answer. Run this on the server: sudo hbc link replace'

/** The people whose container has another version than the part that root runs. */
export async function behind(): Promise<{ old: string[]; database: boolean }> {
  const answer = await ask({ do: 'list' })
  const now = answer?.ok as { people?: { label: string; old?: boolean }[]; shared_old?: boolean } | undefined
  return { old: (now?.people ?? []).filter(({ old }) => old).map(({ label }) => label), database: now?.shared_old === true }
}

function ask(what: object): Promise<Record<string, unknown> | null> {
  return new Promise((done) => {
    let said = ''
    const socket = connect(PLACE.socket, () => { socket.write(`${JSON.stringify(what)}\n`) })
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('data', (data) => { said += data }).on('error', () => { /* told below */ })
      .on('close', () => { try { done(JSON.parse(said)) } catch { done(null) } })
  })
}
