/** The rules for getting in: the one-time link, passkeys, devices. No HTTP here. */
import { randomBytes } from 'node:crypto'
import { forget, PASSKEYS, STILL_APPROVES, switchedOn } from './containers.ts'
import { LoginQuestions } from './login-questions.ts'
import * as passkeys from './passkeys.ts'
import { PendingChallenges, type Pending } from './pending.ts'
import { PhoneRequests } from './phone-requests.ts'
import { Refusal } from './refusal.ts'
import { passkeysMadeFor } from './settings.ts'
import type { Site } from './site.ts'
import { hash, type Passkey, type Session, type SessionSecrets, type Store } from './store.ts'

const DEAD_LINK = 'This link has expired or was replaced by a newer one. Make a new one on the server.'
const DEAD_DEVICE_LINK = 'This link has expired or was already used. Make a new one on the device you came from.'
export const DEVICE_LINK_TTL = 10 * 60_000
const DEAD_REQUEST = 'This code has expired or was already used. Ask for a new one on the computer.'
const OVER = 'This code has ended. Please ask for a new one.'
const TRY_AGAIN = 'That did not work. Please try again.'
const SIGNED_OUT = 'You are signed out. Please sign in again.'

/** What a passkey confirms for a session: a passkey for this device, a link for another one, removing one, or something else that is described. */
type Change = 'add' | 'link' | 'remove' | 'act'
/** While the phone has not answered. */
export const WAITING = { waiting: true } as const
type Waiting = typeof WAITING
/** Something else, for which the rest of home base wants a passkey. */
export interface Act {
  /** What the person confirms, as a question. */
  words: string
  /** Everything it depends on: the confirmation is only good for exactly this. */
  exactly: string
}
const aboutOf = ({ words, exactly }: Act) => `${Buffer.from(words).toString('base64url')}.${hash(exactly)}`
/** about: the passkey to remove, or what `aboutOf` makes of an act. */
const purposeOf = (change: Change, session: string, about = '') => [change, session, about].join(' ')

export class SignIn {
  #store: Store
  #site: Site
  #pending: PendingChallenges
  #questions: LoginQuestions
  #phoneRequests: PhoneRequests
  /** Links for another device, by hash. In memory, and only as long as the session that made it. */
  #deviceLinks = new Map<string, { session: Session; until: number }>()

  constructor(store: Store, site: Site) {
    this.#store = store
    this.#site = site
    this.#pending = new PendingChallenges(store.now)
    this.#questions = new LoginQuestions(store.now)
    this.#phoneRequests = new PhoneRequests(store.now)
  }

  // --- does what someone shows exist? Only to count attempts, and to show the right page. ---

  isSetupLink(link: string): boolean {
    return this.#store.linkOwner(hash(link)) !== null
  }
  isDeviceLink(link: string): boolean {
    try { return Boolean(this.#deviceLink(hash(link))) } catch { return false }
  }
  /** Its number is as good as secret: we never tell it to anyone who is not signed in. */
  knownPasskey(answer: unknown): string | null {
    const passkey = this.#store.passkeyByCredential(passkeys.credentialIdOf(answer))
    return passkey && `passkey ${passkey.id}`
  }

  // --- the one-time link ---

  async setupOptions(link: string): Promise<passkeys.CreationOptions> {
    const linkHash = hash(link)
    const person = this.#store.linkOwner(linkHash)
    if (!person) throw new Refusal(410, DEAD_LINK)
    const options = await passkeys.creationOptions(this.#site, person, [])
    this.#pending.add(options.challenge, { kind: 'setup', linkHash })
    return options
  }

  /** The link is used up here, when the passkey is saved, so opening it (or a preview) costs nothing. */
  async setup(link: string, answer: unknown, deviceName: string): Promise<SessionSecrets> {
    const linkHash = hash(link)
    const asked = this.#take(answer, 'setup')
    if (asked.linkHash !== linkHash) throw new Refusal(400, TRY_AGAIN)
    const credential = await this.#created(answer)
    return this.#store.transaction(() => {
      const person = this.#store.linkOwner(linkHash)
      if (!person) throw new Refusal(410, DEAD_LINK)
      this.#store.useLink(linkHash)
      return this.#store.startSession(person.id, this.#save(person.id, credential, deviceName))
    })
  }

  // --- signing in ---

  async loginOptions(): Promise<passkeys.RequestOptions> {
    return passkeys.requestOptions(this.#site, [], this.#questions.ask('sign in'))
  }

  async login(answer: unknown): Promise<SessionSecrets> {
    const used = await this.#answered(answer, 'sign in')
    return this.#store.transaction(() => {
      if (!this.#store.passkeyUsed(used.id, used.counter)) throw new Refusal(403, TRY_AGAIN)
      return this.#store.startSession(used.personId, used.id)
    })
  }

  // --- a computer that is signed in by a phone ---

  /** For the computer: what goes in the QR code, its own secret, and the number it shows. */
  phoneStart(browser: string, address: string | null) {
    return this.#phoneRequests.start(browser, address)
  }
  /** For a computer that is signed in: the same, for one change to the devices. The answer goes where a passkey's would. */
  phoneConfirm(session: Session, browser: string, address: string | null, change: string, passkeyId: string) {
    if (change !== 'add' && change !== 'link' && change !== 'remove') throw new Refusal(400, TRY_AGAIN)
    if (change === 'remove') this.#removable(session, passkeyId)
    return this.#phoneRequests.start(browser, address, purposeOf(change, session.id, change === 'remove' ? passkeyId : ''))
  }
  #openRequest(request: string) {
    const asked = this.#phoneRequests.read(request)
    if (!asked) throw new Refusal(410, DEAD_REQUEST)
    if (!asked.purpose) return { asked, wants: null }
    const [change, session = '', about = ''] = asked.purpose.split(' ')
    const personId = this.#store.sessionPerson(session)
    const device = personId && this.#store.passkeys(personId).find(({ id }) => id === about)
    if (!personId || (change === 'remove' && !device)) throw new Refusal(410, DEAD_REQUEST)
    return { asked, wants: { change: change as Change, personId, ...(device && { device: { name: device.name, createdAt: device.createdAt } }), ...(change === 'act' && { words: Buffer.from(about.split('.')[0]!, 'base64url').toString() }) } }
  }
  /** For the phone: who asks for what, and the numbers to choose from. */
  phoneLook(request: string) {
    const { asked, wants } = this.#openRequest(request)
    const { browser, address, askedAt } = asked
    return { browser, address, askedAt, numbers: this.#phoneRequests.choices(asked), ...(wants && { change: wants.change, device: wants.device, words: wants.words }) }
  }
  /** The question is for this request and this number only. It does not tell whether the number is right. */
  async phoneOptions(request: string, number: number): Promise<passkeys.RequestOptions> {
    const { asked: { id } } = this.#openRequest(request)
    return passkeys.requestOptions(this.#site, [], this.#questions.ask(`phone ${id} ${number}`))
  }
  /** Says yes to the computer. With `stay` the phone itself is signed in as well, but only when it was about signing in. */
  async phoneAllow(request: string, number: number, answer: unknown, stay: boolean): Promise<SessionSecrets | 'change' | null> {
    const { asked: { id } } = this.#openRequest(request)
    const used = await this.#answered(answer, `phone ${id} ${number}`)
    // Another answer may have been first.
    const { asked, wants } = this.#openRequest(request)
    if (wants && wants.personId !== used.personId) throw new Refusal(403, 'This passkey is of someone else.')
    if (!this.#store.passkeyUsed(used.id, used.counter)) throw new Refusal(403, TRY_AGAIN)
    if (!this.#phoneRequests.decide(asked, number, { personId: used.personId, passkeyId: used.id }))
      throw new Refusal(409, `That was not the number on the computer, so ${wants ? 'nothing was changed' : 'it was not signed in'}. If you did not ask for this yourself, someone else did: do nothing more.`)
    return wants ? 'change' : stay ? this.#store.startSession(used.personId, used.id) : null
  }
  /** For the computer, again and again: null while the phone has not answered. */
  phoneCollect(request: string, secret: string): SessionSecrets | null {
    const answer = this.#phoneRequests.collect(request, secret)
    if (answer === 'waiting') return null
    if (answer === 'over') throw new Refusal(410, OVER)
    const { personId, passkeyId, asked } = answer
    return this.#store.transaction(() => {
      // The passkey may have been removed since, or everything reset.
      if (!this.#store.passkeys(personId).some(({ id }) => id === passkeyId)) throw new Refusal(410, OVER)
      return this.#store.startSession(personId, passkeyId, asked)
    })
  }

  // --- devices: every change asks for an existing passkey, for that one change ---

  async confirmAddOptions(session: Session): Promise<passkeys.RequestOptions> {
    const options = await passkeys.requestOptions(this.#site, this.#store.passkeys(session.personId))
    this.#pending.add(options.challenge, { kind: 'confirm-add', session: session.id })
    return options
  }

  async addOptions(session: Session, confirmation: unknown): Promise<passkeys.CreationOptions | Waiting> {
    if (await this.#confirmed(session, 'add', confirmation) === WAITING) return WAITING
    const options = await passkeys.creationOptions(
      this.#site, this.#store.person(session.personId), this.#store.passkeys(session.personId))
    this.#pending.add(options.challenge, { kind: 'add', session: session.id })
    return options
  }

  /**
   * A computer that a phone let in, and that now has a passkey itself, goes on with that one: a new session in
   * the place of the old. Whether it is in this computer only the browser knows. It is not signed, but it decides
   * nothing else than which passkey of the same person this session ends with. Not said: then nothing changes.
   */
  async add(session: Session, answer: any, deviceName: string): Promise<SessionSecrets | null> {
    if (this.#take(answer, 'add').session !== session.id) throw new Refusal(400, TRY_AGAIN)
    const credential = await this.#created(answer)
    return this.#store.transaction(() => {
      this.#stillSignedIn(session)
      const passkeyId = this.#save(session.personId, credential, deviceName)
      if (answer.authenticatorAttachment !== 'platform' || !this.#store.phoneSessions(session).some(({ current }) => current)) return null
      this.#store.endSession(session.id)
      return this.#store.startSession(session.personId, passkeyId)
    })
  }

  // --- a link for another device, such as a phone that scans it ---

  async confirmLinkOptions(session: Session): Promise<passkeys.RequestOptions> {
    const options = await passkeys.requestOptions(this.#site, this.#store.passkeys(session.personId))
    this.#pending.add(options.challenge, { kind: 'confirm-link', session: session.id })
    return options
  }

  /** The secret part of a link with which one device can add its passkey. Replaces this session's previous one. */
  async deviceLink(session: Session, confirmation: unknown): Promise<string | Waiting> {
    if (await this.#confirmed(session, 'link', confirmation) === WAITING) return WAITING
    this.dropDeviceLink(session)
    const secret = randomBytes(32).toString('base64url')
    this.#deviceLinks.set(hash(secret), { session, until: this.#store.now() + DEVICE_LINK_TTL })
    return secret
  }
  dropDeviceLink(session: Session): void {
    for (const [key, link] of this.#deviceLinks)
      if (link.session.id === session.id || link.until <= this.#store.now()) this.#deviceLinks.delete(key)
  }

  async joinOptions(link: string): Promise<passkeys.CreationOptions> {
    const linkHash = hash(link)
    const { personId } = this.#deviceLink(linkHash)
    const options = await passkeys.creationOptions(this.#site, this.#store.person(personId), this.#store.passkeys(personId))
    this.#pending.add(options.challenge, { kind: 'join', linkHash })
    return options
  }

  async join(link: string, answer: unknown, deviceName: string): Promise<SessionSecrets> {
    const linkHash = hash(link)
    if (this.#take(answer, 'join').linkHash !== linkHash) throw new Refusal(400, TRY_AGAIN)
    const credential = await this.#created(answer)
    return this.#store.transaction(() => {
      const { personId } = this.#deviceLink(linkHash)
      const secrets = this.#store.startSession(personId, this.#save(personId, credential, deviceName))
      this.#deviceLinks.delete(linkHash)
      return secrets
    })
  }

  /** Whose link this is, while it works. It ends with the session that made it, so also with a reset. */
  #deviceLink(linkHash: string): Session {
    const link = this.#deviceLinks.get(linkHash)
    if (!link || link.until <= this.#store.now() || !this.#store.isSessionAlive(link.session.id)) throw new Refusal(410, DEAD_DEVICE_LINK)
    return link.session
  }

  async confirmRemoveOptions(session: Session, passkeyId: string): Promise<passkeys.RequestOptions> {
    this.#removable(session, passkeyId)
    const options = await passkeys.requestOptions(this.#site, this.#store.passkeys(session.personId))
    this.#pending.add(options.challenge, { kind: 'confirm-remove', session: session.id, passkeyId })
    return options
  }

  async remove(session: Session, passkeyId: string, confirmation: unknown): Promise<{ warning?: string } | Waiting> {
    if (await this.#confirmed(session, 'remove', confirmation, passkeyId) === WAITING) return WAITING
    const { credentialId } = this.#store.transaction(() => {
      this.#stillSignedIn(session)
      const passkey = this.#removable(session, passkeyId)
      this.#store.removePasskey(passkeyId)
      return passkey
    })
    return await forget([credentialId]) ? {} : { warning: STILL_APPROVES }
  }

  // --- anything else that asks for a passkey, such as saving a key ---

  async actOptions(session: Session, act: Act): Promise<passkeys.RequestOptions> {
    const options = await passkeys.requestOptions(this.#site, this.#store.passkeys(session.personId))
    this.#pending.add(options.challenge, { kind: 'confirm-act', session: session.id, about: aboutOf(act) })
    return options
  }
  actByPhone(session: Session, browser: string, address: string | null, act: Act) {
    return this.#phoneRequests.start(browser, address, purposeOf('act', session.id, aboutOf(act)))
  }
  /** Goes on only when it was confirmed, or says that the phone has not answered. */
  confirmAct(session: Session, act: Act, confirmation: unknown): Promise<void | Waiting> {
    return this.#confirmed(session, 'act', confirmation, aboutOf(act))
  }

  // --- parts ---

  #take<K extends Pending['kind']>(answer: unknown, kind: K) {
    const asked = this.#pending.take(passkeys.challengeOf(answer), kind)
    if (!asked) throw new Refusal(400, TRY_AGAIN)
    return asked
  }

  async #created(answer: unknown): Promise<passkeys.Credential> {
    const credential = await passkeys.checkCreated(this.#site, passkeys.challengeOf(answer), answer)
    if (!credential) throw new Refusal(400, TRY_AGAIN)
    return credential
  }

  /** Signed questions, for whoever has no session: right, for this purpose, and used up. */
  async #answered(answer: unknown, purpose: string) {
    const question = passkeys.challengeOf(answer)
    if (!this.#questions.isOpen(question, purpose)) throw new Refusal(400, TRY_AGAIN)
    const used = await this.#used(answer)
    if (!this.#questions.use(question, purpose)) throw new Refusal(400, TRY_AGAIN)
    return used
  }

  async #used(answer: unknown) {
    const passkey = this.#store.passkeyByCredential(passkeys.credentialIdOf(answer))
    if (!passkey) throw new Refusal(403, 'This passkey is not known here.')
    const counter = await passkeys.checkUsed(this.#site, passkeys.challengeOf(answer), answer, passkey)
    if (counter === null) throw new Refusal(403, TRY_AGAIN)
    return { id: passkey.id, personId: passkey.personId, counter }
  }

  /**
   * With a passkey here, or with one on a phone: then the confirmation is what the computer got when it
   * asked, and this is called again until the phone has answered. Either is good for this change only, once.
   */
  async #confirmed(session: Session, change: Change, confirmation: any, about = ''): Promise<void | Waiting> {
    if (typeof confirmation?.request === 'string') {
      const answer = this.#phoneRequests.collect(confirmation.request, String(confirmation.secret), purposeOf(change, session.id, about))
      if (answer === 'waiting') return WAITING
      this.#stillSignedIn(session)
      // The passkey may have been removed since.
      if (answer === 'over' || !this.#store.passkeys(session.personId).some(({ id }) => id === answer.passkeyId)) throw new Refusal(410, OVER)
      return
    }
    const asked = this.#take(confirmation, `confirm-${change}`)
    if (asked.session !== session.id || ('passkeyId' in asked && asked.passkeyId !== about) || ('about' in asked && asked.about !== about)) throw new Refusal(400, TRY_AGAIN)
    const used = await this.#used(confirmation)
    if (used.personId !== session.personId) throw new Refusal(403, TRY_AGAIN)
    this.#store.transaction(() => {
      this.#stillSignedIn(session)
      if (!this.#store.passkeyUsed(used.id, used.counter)) throw new Refusal(403, TRY_AGAIN)
    })
  }

  /** Checking a passkey takes a moment, and a reset may have happened meanwhile. */
  #stillSignedIn(session: Session): void {
    if (!this.#store.isSessionAlive(session.id)) throw new Refusal(401, SIGNED_OUT)
  }

  #removable(session: Session, passkeyId: string): Passkey {
    const mine = this.#store.passkeys(session.personId)
    const passkey = mine.find((p) => p.id === passkeyId)
    if (!passkey) throw new Refusal(404, 'That device is not in your list any more.')
    if (mine.length === 1) throw new Refusal(409, 'This is your last passkey. Add another device first.')
    if (mine.length <= PASSKEYS && switchedOn() !== null) throw new Refusal(409, 'Containers for other people need two passkeys, on two devices. Add another device first.')
    return passkey
  }

  #save(personId: string, credential: passkeys.Credential, deviceName: string): string {
    if (this.#store.passkeyByCredential(credential.credentialId)) throw new Refusal(409, 'This passkey is already in use.')
    passkeysMadeFor(this.#store, personId, this.#site)
    return this.#store.addPasskey(personId, credential, deviceName.trim().slice(0, 40) || 'Unnamed device')
  }
}
