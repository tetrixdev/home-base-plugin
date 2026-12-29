/** The commands a person types on the server. */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { createApp } from './app.ts'
import { mayShowLink, terminalOnly } from './link-output.ts'
import { checkChosenFolder, checkLength, localhostPort, makeSocketFolder, proxySocket, SOCKET, socketFolder, type Listener } from './listen.ts'
import { clash, command as rootCommand, forget, freeRoot, setWish, STILL_APPROVES, switchedOn, wish } from './containers.ts'
import { broken, brokenWords, ClaudeCheck } from './claude-code.ts'
import { dropOldCopy } from './data-copy.ts'
import { Door, MAX_HOOK } from './door.ts'
import { trouble } from './health.ts'
import { askedToStop } from './stop.ts'
import { here, install, update } from './install.ts'
import { knowledge } from './knowledge-command.ts'
import { Wrong, type Look } from './knowledge.ts'
import type { Found } from './hiding.ts'
import { KnowledgeRoom } from './knowledge-room.ts'
import { pageRoutes } from './pages.ts'
import { suffix } from './packages.ts'
import { parts } from './parts.ts'
import { explain } from './problems.ts'
import { proxyLines } from './proxy.ts'
import { qrText } from './qr.ts'
import { isRunning, takeLock } from './running.ts'
import { keyRoutes, Secrets } from './secrets.ts'
import { sections } from './sections.ts'
import { insideService, installedWith, runApart, servesOther, UNIT } from './service.ts'
import { address, chatOn, chosenFolder, claudeOn, knowledgeOn, managed, passkeysElsewhere, readAddress, readFolder, setAddress, setChat, setChosenFolder, setClaude, setKnowledge, setManaged, siteFor } from './settings.ts'
import { shared } from './shared-command.ts'
import { localSite, publicSite, type Site } from './site.ts'
import { SoundPrograms } from './sound-programs.ts'
import { LINK_TTL, Store } from './store.ts'
import { dropNote } from './way-back.ts'

const PORT = 8320

export async function run(args: string[]): Promise<number> {
  // Whoever names a data folder means another home base than the installed one.
  if (!process.env.HOME_BASE_DATA)
    for (const [name, value] of Object.entries(installedWith())) process.env[name] ||= value
  const folder = resolve(process.env.HOME_BASE_DATA
    || join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), `home-base${suffix}`))
  process.env.HOME_BASE_DATA = folder
  try {
    return await runIn(folder, args)
  } catch (error) {
    const message = explain(error, folder)
    if (message === null) throw error
    return fail(message)
  }
}

async function runIn(folder: string, args: string[]): Promise<number> {
  // Only what a person types can show a link. A service says `start`: its output is a log, which others may read.
  const [command = 'here', ...given] = args
  const at = command === 'install' ? given.indexOf('--containers') : -1
  const people = at < 0 ? null : given.splice(at, 2)[1] ?? ''
  const options: string[] = command === 'install' ? given.filter((each) => each === '--chat' || each === '--managed' || each === '--move') : []
  const rest = given.filter((each) => !options.includes(each))
  const starts = command === 'here' || command === 'start'
  if (process.getuid?.() === 0) return fail('Please run this as an ordinary user, not as root.')
  const takes: Record<string, number> = { here: 0, start: 0, install: 2, update: 1, health: 0, link: 0, reset: 0, address: 2, claude: 1, chat: 1, containers: 1, passkeys: 0, busy: 0, knowledge: Infinity, shared: Infinity }
  if (!Object.hasOwn(takes, command) || rest.length > takes[command]!) {
    return fail(`Usage: ./home-base [command]
  (none)                            run it here, until Ctrl+C
  install                           keep it running, only on this machine or at the address it has
  install https://home.example.org  the same, at this address; a folder for its socket may follow
  install --chat [...]              the same, with the chat, dictating and calling; for private use only
  install --managed [...]           the same, for who sets it up for somebody else and sees to the address
  install --move [...]              the same, and this folder takes over from the one that had the service
  install --containers people.example.org
                                    the same, and what is left to do to give other people a container here
  update [--yes]                    get the newest version; --yes: without asking
  health                            is it running, and what is wrong?
  link                              a link for the first passkey
  reset                             lost your passkey: start over with a new one
  address [... | off]               the address, and what a web server needs for it
  claude on | claude off            with or without the Claude page
  chat on | chat off                a chat in the place of the terminal; for private use only
  containers [people.example.org | off]
                                    containers for other people on this server
  busy                              is Claude at work now? Exit 0: yes
  knowledge on | knowledge off      notes, lists and small pages; other words are for Claude: knowledge help`)
  }
  if (command === 'shared') {
    process.umask(0o077)
    return await shared(folder, rest)
  }
  const port = Number(process.env.HOME_BASE_PORT || PORT)
  if (!Number.isInteger(port) || port < 0 || port > 65535) return fail('HOME_BASE_PORT is not a port number.')

  const umask = process.umask(0o077)
  const lock = starts ? takeLock(folder) : null
  let opened: Listener | undefined
  let app: ReturnType<typeof createApp> | undefined
  let check: ClaudeCheck | undefined
  let room: KnowledgeRoom | undefined
  let door: Door | undefined
  const store = new Store(folder)
  const person = store.owner()
  const forSocket = () => chosenFolder(store) ?? socketFolder(folder)
  const isEmpty = () => store.passkeys(person.id).length === 0
  const howToLink = () => `To set up a passkey, run this${person.setUpAt === null ? '' : ' in your own terminal'}: ./home-base link`
  const printLink = () => {
    // A running one knows best: a new address is only used after a restart.
    const running = starts || isRunning(folder)
    const origin = (running || !address(store) ? store.note('origin') : null) ?? siteFor(store, port).origin
    const link = `${origin}/#setup=${store.newLink(person.id)}`
    // The secret is after the #, which browsers never send along or log.
    console.log(`\nOpen this link to set up your passkey. It works once, for ${LINK_TTL / 60_000} minutes:\n`)
    console.log(`  ${link}\n`)
    // At localhost a phone would look for home base on itself.
    if (origin.startsWith('https:')) console.log(`Or scan it with your phone:\n\n${qrText(link, Boolean(process.stdout.isTTY))}\n`)
    if (!running)
      console.log(`Home base is not running now. Start it first: ./home-base install\nIf that shows a link too, use that one.\n`)
  }

  const tellMoved = (site: Site) => {
    const name = passkeysElsewhere(store, person.id, site)
    if (!name) return
    console.log(`
Your passkeys are for ${name}. They do not work at ${site.rpId}, and cannot be moved.
To go on at ${site.rpId}: start home base there, and run this in your own terminal: ./home-base reset
  It removes those passkeys and gives a link to make a new one. Nothing else is deleted.
To go back, with the passkeys you have: ./home-base address ${name === 'localhost' ? 'off' : name}
`)
  }

  try {
    if (command === 'link') {
      if (!isEmpty()) return fail(`This home base is already set up. Lost your passkey? Use: ./home-base reset`)
      if (!mayShowLink(person)) return fail(terminalOnly(`./home-base link`))
      printLink()
      return 0
    }

    if (command === 'reset') {
      if (person.setUpAt === null) return fail(`This home base is not set up yet. Use: ./home-base link`)
      if (!mayShowLink(person)) return fail(terminalOnly(`./home-base reset`))
      console.log('This removes all passkeys and signs out every device. Nothing else is deleted.')
      const ask = createInterface({ input: process.stdin, output: process.stdout })
      const answer = await ask.question('Type "reset" to continue: ').finally(() => ask.close())
      if (answer.trim() !== 'reset') return fail('Nothing was changed.')
      const gone = store.passkeys(person.id).map(({ credentialId }) => credentialId)
      store.transaction(() => store.resetPerson(person.id))
      if (switchedOn() !== null) console.log(await forget(gone) ? 'They can not approve things for the containers any more either. For the new ones, two of them: sudo hbc link' : STILL_APPROVES)
      printLink()
      return 0
    }

    // For the administrator's `sudo hbc link`. Nothing in it is secret.
    if (command === 'passkeys') {
      const known = passkeysElsewhere(store, person.id, siteFor(store, port)) ? [] : store.passkeys(person.id)
      console.log(JSON.stringify(known.map(({ credentialId, publicKey }) => ({ id: credentialId, key: Buffer.from(publicKey).toString('base64url') }))))
      return 0
    }

    if (command === 'busy') {
      const busy = isRunning(folder) && Number(store.note(BUSY)) > Date.now() - 2 * LOOK
      console.log(busy ? 'Claude is at work.' : 'Nothing goes on now.')
      return busy ? 0 : 1
    }

    if (command === 'containers') {
      const [typed] = rest
      if (typed) setWish(store, typed === 'off' ? null : typed)
      const origin = address(store)
      const name = wish(store)
      if (switchedOn() !== null)
        console.log(typed === 'off' ? 'It is still on. To take it away, once nobody is left in it: sudo hbc uninstall' : 'Containers for other people are on. Ask Claude, or on the server: sudo hbc')
      else if (!name || !origin)
        console.log('Containers for other people are off. To give family or colleagues one on this server: ./home-base containers people.example.org')
      else {
        console.log(`Containers for other people, under ${name}. Two DNS records have to lead to this server: approve.${new URL(origin).hostname} and *.${name}\nThen: ${rootCommand(name, origin)}`)
        if (freeRoot()) console.log(`\n${FREE_ROOT}`)
      }
      return 0
    }

    if (command === 'health') {
      const wrong = await trouble(store)
      const version = store.note('running')?.split(' ')[0]
      const other = store.note('running') === here() ? '' : '. Another version is here but not started: ./home-base install'
      if (wrong) console.error(wrong)
      else console.log(`Home base ${version ?? 'of an older version'} is running at ${store.note('origin')}${other}`)
      for (const { name, says, fix } of await parts(store)) console.log(`  ${(fix ? 'to do' : 'ok').padEnd(7)}${name}: ${says}${fix ? `:\n${' '.repeat(9)}${fix}` : ''}`)
      return wrong ? 1 : 0
    }

    const other = command === 'update' || (command === 'install' && !options.includes('--move')) ? servesOther() : null
    if (other) return fail(`${UNIT} belongs to the home base in ${other}, not to this one. Nothing was changed.
A second one beside it needs a name of its own first, in this folder: echo test > .place
To let this folder take over from that one, with its data: ./home-base install --move`)
    if (command === 'update') {
      if (rest[0] !== undefined && rest[0] !== '--yes') return fail('Usage: ./home-base update [--yes]')
      return await update(store, isRunning(folder) ? store.note('running') ?? 'unknown' : null, rest[0] === '--yes')
    }

    if (command === 'install' && insideService()) {
      runApart(`home-base${suffix}-install`, args)
      console.log(`This goes on by itself, and home base restarts in a moment. What it said: journalctl --user -u home-base${suffix}-install`)
      return 0
    }

    if (command === 'address' || command === 'install') {
      const [typed, typedFolder] = rest
      const isManaged = options.includes('--managed')
      if (isManaged && (typed === 'off' || !typed && !address(store))) return fail('--managed is about an address. Give it too: ./home-base install --managed https://home.example.org')
      if (typed) {
        const origin = typed === 'off' ? null : readAddress(typed)
        if (!origin && typedFolder) return fail(`Usage: ./home-base address off`)
        const wanted = typedFolder ? readFolder(typedFolder) : chosenFolder(store)
        if (wanted) checkLength(wanted)
        clash(people || wish(store), origin)
        const changed = origin !== address(store) || wanted !== chosenFolder(store)
        setAddress(store, origin)
        if (origin && wanted) setChosenFolder(store, wanted)
        // Choosing an address here is choosing to use Claude there. A choice for "off" stays.
        if (command === 'install' && origin && !store.note('setting:claude')) setClaude(store, true)
        if (command === 'address' && changed && isRunning(folder)) console.log('Home base is running. Stop it and start it again to use this.\n')
      }
      if (isManaged) setManaged(store, address(store)!)
      if (people !== null) setWish(store, people)
      if (options.includes('--chat')) {
        setClaude(store, true)
        setChat(store, true)
      }
      const site = siteFor(store, port)
      if (command === 'install') {
        tellMoved(site)
        const chosen = chosenFolder(store)
        if (site.localOnly) { /* a port */ } else if (chosen) checkChosenFolder(chosen)
        else makeSocketFolder(forSocket())
        await install(store)
        if (isEmpty() && process.stdout.isTTY && mayShowLink(person)) printLink()
        else if (isEmpty()) console.log(`\n${howToLink()}`)
        return 0
      }
      console.log(site.localOnly ? 'Home base is only reached on this machine.' : `The address is ${site.origin}`)
      tellMoved(site)
      if (site.localOnly) return 0
      if (!claudeOn(store)) console.log(CLAUDE_IS_OFF)
      if (managed(store)) {
        console.log('It is managed by the server. If it does not work, ask whoever runs that server.')
        return 0
      }
      const chosen = chosenFolder(store)
      if (chosen) checkChosenFolder(chosen)
      else makeSocketFolder(forSocket())
      console.log(`\nWhat your own proxy needs:\n\n${proxyLines(site, forSocket(), SOCKET, chosen !== null)}`)
      return 0
    }

    if (command === 'claude') {
      const [choice] = rest
      if (choice !== undefined && choice !== 'on' && choice !== 'off') return fail(`Usage: ./home-base claude on | off`)
      const before = claudeOn(store)
      if (choice) setClaude(store, choice === 'on')
      const on = claudeOn(store)
      console.log(on ? 'The Claude page is on.' : CLAUDE_IS_OFF)
      if (on && address(store)) console.log(`Whoever gets in at ${address(store)} can do there whatever your account can do on this machine.`)
      if (before !== on && isRunning(folder)) console.log('Home base is running. Stop it and start it again to use this.')
      return 0
    }

    if (command === 'chat') {
      const [choice] = rest
      if (choice !== undefined && choice !== 'on' && choice !== 'off') return fail(`Usage: ./home-base chat on | off`)
      const before = chatOn(store)
      if (choice) setChat(store, choice === 'on')
      const on = chatOn(store)
      console.log(on ? 'The chat is on. What is said in it is kept in the data folder, until you delete it there.'
        : claudeOn(store) ? 'The chat is off. The terminal stays.' : CLAUDE_IS_OFF)
      if (before !== on && isRunning(folder)) console.log('Home base is running. Stop it and start it again to use this.')
      return 0
    }

    if (command === 'knowledge') {
      const [choice] = rest
      if (choice !== 'on' && choice !== 'off') return await knowledge(folder, rest, store.note('origin') ?? siteFor(store, port).origin, lookForKeys(store))
      setKnowledge(store, choice === 'on')
      console.log(`Notes, lists and pages are ${choice}.${choice === 'off' ? ' What is in them stays.' : ''}`)
      if (isRunning(folder)) console.log('Home base is running. Stop it and start it again to use this.')
      return 0
    }

    if (!lock) {
      return fail(`This home base is already in use: it is running${store.note('origin') ? ` at ${store.note('origin')}` : ''}.\n` +
        'Open that address, or stop it first (Ctrl+C in its terminal).')
    }
    // From before anyone can reach us, so that a stop in the first moment is a neat one too.
    const stop = askedToStop()
    const origin = address(store)
    let site: Site
    if (origin) {
      opened = await proxySocket(forSocket(), chosenFolder(store) !== null)
      site = publicSite(origin)
    } else {
      const listener = await localhostPort(port)
      opened = listener
      site = localSite(listener.port)
    }
    // At localhost, another program could have listened here while we were off, and collected
    // session secrets. And a session belongs to one address.
    if (site.localOnly || store.note('origin') !== site.origin) store.endAllSessions()
    store.setNote('origin', site.origin)
    store.setNote('running', here())
    dropOldCopy(folder)
    setInterval(() => dropOldCopy(folder), 24 * 60 * 60_000).unref()
    const withClaude = claudeOn(store)
    const surroundings = { env: process.env, umask }
    const secrets = withClaude ? new Secrets(store) : null
    if (secrets) door = await Door.open(secrets)
    const programs = new SoundPrograms(folder, process.env)
    if (chatOn(store)) check = new ClaudeCheck(store, programs, surroundings)
    // Also when Claude is off: a page of the person saves too.
    const kept = secrets ?? new Secrets(store)
    if (knowledgeOn(store)) room = new KnowledgeRoom(folder, (line) => console.log(line), { managed: managed(store), look: (value) => kept.hider.where(value) })
    app = createApp(site, store, {
      // Left out here, it does not exist for the rest of the program: no page, no connection, no start.
      sections: door ? sections(store, { ...surroundings, door }, chatOn(store), programs) : [],
      routes: { ...(secrets && keyRoutes(secrets)), ...(room && pageRoutes(room.ready)) },
      ...(room && { pages: room.pages }),
      ...(!withClaude && { hint: CLAUDE_IS_OFF }),
      ...(check && { notice: () => brokenWords(store), instead: () => broken(store).chat ? 'terminal' : null }),
    }, site.localOnly ? undefined : (line) => console.log(`${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC  ${line}`))
    opened.serve(app)
    // It runs, so if it came by an update there is no way back any more: what the person does from now on would get lost.
    dropNote()
    check?.start()
    setInterval(() => { if (app?.busy()) store.setNote(BUSY, String(Date.now())) }, LOOK).unref()
    if (site.localOnly) {
      console.log(`Home base is running at ${site.origin}, only on this machine. Stop it with Ctrl+C.`)
      console.log('Other programs running under your account on this machine can reach your home base.')
    } else {
      console.log(`Home base is running at ${site.origin}, through your own nginx. Stop it with Ctrl+C.`)
      console.log(`What nginx needs for that: ./home-base address`)
    }
    if (!withClaude) console.log(CLAUDE_IS_OFF)
    tellMoved(site)
    if (isEmpty() && command === 'here' && process.stdout.isTTY && mayShowLink(person)) printLink()
    else if (isEmpty()) console.log(howToLink())
    await stop
    return 0
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException
    const another = `HOME_BASE_PORT=8400 ./home-base`
    if (code === 'EADDRINUSE')
      return fail(`Port ${port} is already in use by another program. Stop that, or use another port: ${another}`)
    if (code === 'EACCES' && syscall === 'listen')
      return fail(`Your account may not use port ${port}. Use one from 1024 up: ${another}`)
    throw error
  } finally {
    // Claude first, and the lock last: the next one finds nothing of ours still running.
    await Promise.all([check?.close(), app?.close(), opened?.close(), room?.close()])
    await door?.close()
    store.close()
    lock?.release()
  }
}

/** When Claude was last seen at work, for the command `busy`. */
const BUSY = 'busy'
const LOOK = 15_000
const FREE_ROOT = `Know this first: your account becomes administrator here without a password (sudo), so Claude can too. Then your
passkey only guards against mistakes, not against a Claude that was tricked. What helps is an account of its own for
administering this server, that you log in to directly, and no sudo for this one. A password for sudo does not repair
it, because Claude could watch you type it.`

const CLAUDE_IS_OFF =
  `The Claude page is off. To turn it on, run this on the server and restart home base: ./home-base claude on`

/** Bytes. Far below what the door takes at once, because home base answers nobody else while it looks. */
const AT_ONCE = 8 * 1024 * 1024
/**
 * For a command. In a Claude that home base started, home base itself looks: the file that opens the keys
 * is then not opened by another process, which could be in the way of home base just then.
 */
function lookForKeys(store: Store): Look {
  const { HOME_BASE_KEYS: door, HOME_BASE_KEYS_CODE: code } = process.env
  let secrets: Secrets | undefined
  if (!door || !code) return (value) => (secrets ??= new Secrets(store)).hider.where(value)
  const ask = async (text: string): Promise<Found | null> => {
    // Not left to the door: it answers while this is still being sent, and then that answer is sometimes lost.
    if (Buffer.byteLength(text) > MAX_HOOK) throw new Wrong('Not done: this is too much at once to look for keys in. Do it in parts.')
    const answer = await fetch(`${door}/where`, { method: 'POST', headers: { authorization: `Bearer ${code}` }, body: text }).catch(() => null)
    if (!answer?.ok) throw new Wrong('Not done: home base could not look for keys in this. Is it still running?')
    return (await answer.json()).found
  }
  return async (value) => {
    if (!Array.isArray(value)) return ask(JSON.stringify(value))
    // By size and not by number: rows of a history can be small or some megabytes each.
    for (let from = 0, to = 0; from < value.length; from = to) {
      const piece: string[] = []
      for (let size = 0; to < value.length && size < AT_ONCE; to++) size += Buffer.byteLength(piece[piece.push(JSON.stringify(value[to]) ?? 'null') - 1]!)
      const found = await ask(`[${piece.join()}]`)
      if (found) return { ...found, path: [from + Number(found.path[0]), ...found.path.slice(1)] }
    }
    return null
  }
}
function fail(message: string): number {
  console.error(message)
  return 1
}
