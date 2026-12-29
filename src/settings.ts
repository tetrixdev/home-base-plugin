/** What the owner chose with the commands `address` and `claude`. Used from the next start on. */
import { isIP } from 'node:net'
import { normalize } from 'node:path'
import { Problem } from './problems.ts'
import { localSite, publicSite, type Site } from './site.ts'
import type { Store } from './store.ts'

const ADDRESS = 'setting:address'
const FOLDER = 'setting:socket-folder'
const MANAGED = 'setting:address-managed'
const CLAUDE = 'setting:claude'
const CHAT = 'setting:chat'
const KNOWLEDGE = 'setting:knowledge'

/** The public address, such as "https://home.example.org", or null for "only on this machine". */
export const address = (store: Store): string | null => store.note(ADDRESS)
/**
 * Whoever set this up said that they see to it that the address leads here. Then it is no work for the
 * person. The note holds which address, because an older version changes the address and leaves the note.
 */
export const managed = (store: Store): boolean => address(store) !== null && store.note(MANAGED) === address(store)
export const setManaged = (store: Store, origin: string): void => store.setNote(MANAGED, origin)
export const managedWords = (origin: string): string => `${origin}, managed by the server. If it does not work, ask whoever runs that server`
/** Where the socket for the person's own proxy goes, if they chose that. */
export const chosenFolder = (store: Store): string | null => store.note(FOLDER)
export const setChosenFolder = (store: Store, folder: string): void => store.setNote(FOLDER, folder)
export const siteFor = (store: Store, port: number): Site => {
  const origin = address(store)
  return origin ? publicSite(origin) : localSite(port)
}

/** Without a choice: on for this machine only, off once others can reach it. */
export const claudeOn = (store: Store): boolean =>
  store.note(CLAUDE) === null ? address(store) === null : store.note(CLAUDE) === 'on'
export const setClaude = (store: Store, on: boolean): void => store.setNote(CLAUDE, on ? 'on' : 'off')

/** The chat page, beside the terminal. Off until chosen. */
export const chatOn = (store: Store): boolean => claudeOn(store) && store.note(CHAT) === 'on'
export const setChat = (store: Store, on: boolean): void => store.setNote(CHAT, on ? 'on' : 'off')

/** Notes, lists and small pages, in a Postgres of its own. */
export const knowledgeOn = (store: Store): boolean => store.note(KNOWLEDGE) === 'on'
export const setKnowledge = (store: Store, on: boolean): void => store.setNote(KNOWLEDGE, on ? 'on' : 'off')

export function setAddress(store: Store, origin: string | null): void {
  if (origin === address(store)) return
  store.transaction(() => {
    if (origin) store.setNote(ADDRESS, origin)
    else for (const note of [ADDRESS, FOLDER]) store.deleteNote(note)
    store.deleteNote(MANAGED)
    // "On" was chosen for the old address. Who can reach the new one is another question.
    if (store.note(CLAUDE) === 'on') store.deleteNote(CLAUDE)
  })
}

/** The exact origin of what a person typed, or a Problem that says what is wrong. */
export function readAddress(typed: string): string {
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`)
  } catch {
    throw new Problem(`"${typed}" is not an address. Use one like https://home.example.org`)
  }
  if (url.protocol !== 'https:') throw new Problem('The address must start with https://. Browsers allow passkeys only there.')
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password)
    throw new Problem('Give only the name, without anything after it, like https://home.example.org')
  const name = url.hostname
  if (isIP(name.replace(/^\[|\]$/g, ''))) throw new Problem('Passkeys need a name and do not work on a number like this. Use one like https://home.example.org')
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$/.test(name) || name.endsWith('.localhost'))
    throw new Problem(`"${name}" is not a full name. Use one like https://home.example.org`)
  return url.origin
}

/** The folder a person typed for the socket. It ends up in commands and in settings of the web server. */
export function readFolder(typed: string): string {
  const folder = normalize(typed).replace(/(.)\/+$/, '$1')
  if (!/^\/[\w.+/-]+$/.test(folder)) throw new Problem('Give the whole path of the folder, starting with /, with only letters, digits and . _ + - in it.')
  if (folder.endsWith('.conf')) throw new Problem('Choose a name that does not end in .conf: a web server may read that as settings.')
  return folder
}

/** The name a person's passkeys were made for, when that is another than the one now used. */
export function passkeysElsewhere(store: Store, personId: string, site: Site): string | null {
  if (store.passkeys(personId).length === 0) return null
  // Those made before there was a choice have no note: they are for localhost.
  const name = store.note(`passkeys-for:${personId}`) ?? 'localhost'
  return name === site.rpId ? null : name
}
export const passkeysMadeFor = (store: Store, personId: string, site: Site): void =>
  store.setNote(`passkeys-for:${personId}`, site.rpId)
