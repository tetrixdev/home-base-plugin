/** Everything home base needs to work, each in plain words with the one thing that puts it right. */
import { spawnSync } from 'node:child_process'
import { connect } from 'node:net'
import { readFileSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { findClaude, homeOf, isSignedIn, type Env } from './claude.ts'
import { broken, getClaude, installerCommand, SOUND_WORKED, tooOld, updateClaude, versionOf, type Broken } from './claude-code.ts'
import { behind, command as rootCommand, freeRoot, knownPeople, movedFrom, sharedHalfway, switchedOn, wish } from './containers.ts'
import { reachable } from './health.ts'
import { lastBackup } from './kept-postgres.ts'
import { openKnowledge } from './knowledge-room.ts'
import { place, root } from './packages.ts'
import { Postgres } from './postgres.ts'
import { inWindows, isServiceActive, staysOn } from './service.ts'
import { address, chatOn, claudeOn, knowledgeOn, managed, managedWords } from './settings.ts'
import { SoundPrograms } from './sound-programs.ts'
import { records } from './sound-room.ts'
import type { Store } from './store.ts'

export interface Part {
  name: string
  says: string
  /** What to do about it. Without it, all is well. */
  fix?: string
}

export const WINDOW = 'Windows stops it soon after you close the last window of this Linux, so keep one open while you use home base. After a restart of Windows, open one again.'

/** To be pasted anywhere. */
const typed = (path: string) => /^[\w./-]+$/.test(path) ? path.replace(`${homedir()}/`, '~/') : `'${path.replaceAll("'", `'\\''`)}'`
const command = (words: string) => `${typed(join(root, 'home-base'))} ${words}`
const ours = command('install')

/** Without a name of its own. The same port on both sides, because home base answers to no other address. */
const tunnel = (store: Store) => `ssh -L ${[0, 1].map(() => new URL(store.note('origin') ?? 'http://localhost').port || 8320).join(':localhost:')} ${userInfo().username}@SERVER`

/** The person can have chosen that in Claude's own settings, where it also counts for ours. */
function hooksOff(env: Env): boolean {
  try { return JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR || join(homeOf(env), '.claude'), 'settings.json'), 'utf8')).disableAllHooks === true } catch { return false }
}
/** In the order in which a person can do something about them: a passkey belongs to an address, and signing in to Claude goes on the page. */
export async function parts(store: Store): Promise<Part[]> {
  const origin = address(store)
  const env = process.env
  const file = claudeOn(store) ? findClaude(env) : null
  const sound = chatOn(store) ? new SoundPrograms(store.folder, env).find() : null
  const [leads, version, signedIn, hears] = await Promise.all([
    origin && !managed(store) && reachable(origin), file && versionOf(file, env), file && isSignedIn(file, env), sound && records(sound)])
  const all: Part[] = [{ name: 'Node.js', says: `${process.version.slice(1)}${process.execPath.startsWith(join(root, '.node')) ? ', its own' : ''}, with the packages` }]

  if (!isServiceActive()) all.push({ name: 'Service', says: 'Nothing starts home base by itself', fix: ours })
  else if (!staysOn()) all.push({ name: 'Service', says: 'To have it start by itself after a reboot, and stay on when you log out', fix: `sudo loginctl enable-linger ${userInfo().username}` })
  else all.push({ name: 'Service', says: inWindows() ? `starts by itself. ${WINDOW}` : 'starts by itself, also after a reboot' })

  if (origin && managed(store)) all.push({ name: 'Address', says: managedWords(origin) })
  else if (origin) all.push(leads ? { name: 'Address', says: `${origin} leads here` } : { name: 'Address', ...await webServer(origin) })
  else if (env.SSH_CONNECTION) all.push({ name: 'Address', says: `It is only reached on this machine itself. To open it on your own computer, run this there, with the address of this server, and leave it open:\n     ${tunnel(store)}\n     To use it from your phone it needs a name that leads here, and that comes before the passkey`, fix: command('install https://home.example.org') })
  else all.push({ name: 'Address', says: 'only on this machine' })

  all.push(store.passkeys(store.owner().id).length ? { name: 'Passkey', says: 'there is one' } : { name: 'Passkey', says: 'There is none yet', fix: command('link') })
  if (knowledgeOn(store)) all.push(await knowledgeAnswers(store) ? knowledgeUpdates(store) : { name: 'Knowledge', says: 'The database for notes, lists and pages does not answer', fix: ours })
  const people = wish(store)
  const on = switchedOn()
  if (on && origin && on !== new URL(origin).hostname) all.push({ name: 'Containers', says: `They still know home base as ${on}`, fix: `sudo hbc home ${new URL(origin).hostname}` })
  else if (on) {
    const { old, database } = await behind()
    all.push({ name: 'Containers', says: `for other people: on${freeRoot() ? '. Your account becomes administrator without a password, so Claude can too, and approving only guards against mistakes' : ''}${old.length ? `. Another version is in: ${old.join(', ')}` : ''}`, ...(old.length && { fix: 'sudo hbc update all' }) })
    const from = movedFrom()
    if (from && origin) all.push({ name: 'Containers', says: `They still belong to the home base in ${from}, so passkeys and updates come from there. To let them follow this one`, fix: rootCommand(knownPeople() ?? people ?? 'people.example.org', origin) })
    if (sharedHalfway()) all.push({ name: 'Shared data', says: 'Switching it on stopped halfway, so nobody can use it now. Nothing is lost. To finish', fix: 'sudo hbc shared on' })
    if (database) all.push({ name: 'Shared data', says: 'Its database had no update for a month, also not for security', fix: 'sudo hbc shared update' })
  }
  else if (people && origin) all.push({ name: 'Containers', says: `For other people they need administrator rights. First, two DNS records have to lead to this server: approve.${new URL(origin).hostname} and *.${people}. Then`, fix: rootCommand(people, origin) })
  if (!claudeOn(store)) return all

  if (!file) all.push({ name: 'Claude Code', says: 'It is not here', fix: place === null ? ours : installerCommand })
  else if (!version) all.push({ name: 'Claude Code', says: 'It does not run', fix: `${typed(file)} doctor` })
  else if (tooOld(version)) all.push({ name: 'Claude Code', says: `${version} is too old for home base`, fix: `${typed(file)} update` })
  else if (signedIn === false) all.push({ name: 'Claude Code', says: `${version}, not signed in to Claude yet. You can do that on the page of home base too, in the terminal there`, fix: `${typed(file)} auth login` })
  else all.push({ name: 'Claude Code', says: `${version}${signedIn ? ', signed in' : ''}` })
  if (hooksOff(env)) all.push({ name: 'Keys', says: 'Your settings of Claude Code turn off all hooks (disableAllHooks), so what Claude reads in files is not looked through for your keys. What commands say still is. To have all of it, take that line out of', fix: join(env.CLAUDE_CONFIG_DIR || join(homeOf(env), '.claude'), 'settings.json') })
  if (!chatOn(store)) return all

  const wrong = broken(store)
  const how = ({ says, back }: Broken) => ({ says: says.trim(), fix: back ? back.replace(/^claude/, typed(file ?? 'claude')) : ours })
  all.push(wrong.chat ? { name: 'Chat', ...how(wrong.chat) } : { name: 'Chat', says: 'on' })
  if (!hears) all.push({ name: 'Dictating', says: sound ? 'The sound programs do not work' : 'The sound programs are not here', fix: ours })
  else {
    all.push(wrong.voice ? { name: 'Dictating', ...how(wrong.voice) } : { name: 'Dictating', says: 'the sound programs work' })
    all.push(wrong.call ? { name: 'Calling', ...how(wrong.call) } : { name: 'Calling', says: 'uses the same sound programs' })
  }
  return all
}

/** Home base looks for them every week by itself, so a month without means that something is in the way. */
function knowledgeUpdates(store: Store): Part {
  const postgres = new Postgres(store.folder)
  const looked = postgres.looked()
  const last = lastBackup(store.folder)
  const since = last ? Date.parse(last) : statSync(join(store.folder, 'postgres', 'data', 'PG_VERSION')).mtimeMs
  if (Date.now() - since > 3 * 24 * 60 * 60_000) return { name: 'Knowledge', says: `There is no backup of notes, lists and pages ${last ? `since ${last}` : 'yet'}. Is the disk full? The log of home base says why`, fix: ours }
  const works = `notes, lists and pages work, with Postgres ${postgres.version()}`
  if (looked && Date.now() - looked.getTime() < 30 * 24 * 60 * 60_000) return { name: 'Knowledge', says: works }
  return { name: 'Knowledge', says: `${works}. It could not look for security updates ${looked ? `since ${looked.toISOString().slice(0, 10)}` : 'yet'}. They come from your Debian or Ubuntu, over the internet. This says what is in the way`, fix: 'apt-cache policy postgresql' }
}
async function knowledgeAnswers(store: Store): Promise<boolean> {
  const knowledge = openKnowledge(store.folder, () => null)
  try { return await knowledge?.latest('own') !== undefined } catch { return false } finally { await knowledge?.close() }
}

/** What can be had without an administrator. Nothing of it stops home base itself, so it only tells. */
export async function getParts(store: Store): Promise<string[]> {
  if (!claudeOn(store)) return []
  const env = process.env
  const said: (string | null)[] = []
  if (place === null && !findClaude(env)) said.push(getClaude(env))
  if (chatOn(store)) {
    const programs = new SoundPrograms(store.folder, env)
    const found = programs.find()
    said.push(await (found && !await records(found) ? programs.fetch() : programs.refresh()).then(() => {
      // From now on, home base repairs them by itself.
      store.setNote(SOUND_WORKED, 'yes')
      return null
    }, (error) => (error as Error).message))
  }
  return said.filter((each) => each !== null)
}
/** Claude Code updates itself, but only while it is used. A second home base leaves it alone: the first uses the same one. */
export async function newerClaude(store: Store): Promise<string[]> {
  const said = place === null && claudeOn(store) && findClaude(process.env) ? await updateClaude(process.env) : null
  return said === null ? [] : [said]
}
/** What `getParts` is about to do, for the person to know beforehand. */
export function missing(store: Store): string[] {
  if (!claudeOn(store)) return []
  return [
    ...(place !== null || findClaude(process.env) ? [] : ['Claude Code, with its own installer, about 330 MB']),
    ...(chatOn(store) && !new SoundPrograms(store.folder, process.env).find() ? ['the sound programs for dictating, about 90 MB, of which it keeps 20'] : []),
  ]
}

/** One command for the two usual cases; it is the person who runs it. */
async function webServer(origin: string): Promise<Pick<Part, 'says' | 'fix'>> {
  const { host } = new URL(origin)
  const what = `${origin} does not lead here yet. Its name has to point to this machine, and then a web server has to pass it on`
  if (!await listens(443)) return { says: `${what}. There is none here. This installs Caddy from the package source of its makers, which also takes care of the certificate, and asks for sudo`, fix: `sh ${typed(join(root, 'setup/caddy.sh'))} ${host}` }
  const docker = spawnSync('docker', ['ps', '--filter', 'publish=443', '--format', '{{.Image}}'], { encoding: 'utf8', timeout: 10_000 })
  if (/nginx/.test(docker.stdout ?? '')) return { says: `${what}. There is an nginx in a container here. This adds one site to it and changes nothing else`, fix: `sh ${typed(join(root, 'setup/nginx-container.sh'))} ${host}` }
  return { says: `${what}. There is one here already. What it needs`, fix: command('address') }
}
const listens = (port: number) => new Promise<boolean>((done) => {
  const socket = connect({ port, host: '127.0.0.1', timeout: 1000 }, () => { socket.destroy(); done(true) })
    .on('error', () => done(false)).on('timeout', () => { socket.destroy(); done(false) })
})
