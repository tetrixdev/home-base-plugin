/** The commands `install` and `update`. `install` asks nothing, and neither touches the person's own web server. */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { copyData } from './data-copy.ts'
import { reachable, trouble } from './health.ts'
import { newerNode, prepare, root, suffix, takeNode, tidy } from './packages.ts'
import { getParts, missing, newerClaude, parts, WINDOW } from './parts.ts'
import { Problem } from './problems.ts'
import { takeLock } from './running.ts'
import { insideService, inWindows, isServiceActive, keepOn, runApart, startService, stopService, UNIT } from './service.ts'
import { address, claudeOn, managed, managedWords } from './settings.ts'
import type { Store } from './store.ts'
import { dropNote, setNote, takeUpdate, wayBack, type Note } from './way-back.ts'

/** Starts it as a service, waits until it answers, gets what is missing, and says what is left for the person. */
export async function install(store: Store): Promise<void> {
  const origin = address(store)
  const get = missing(store)
  if (get.length) console.log(`This gets, for your account only and without sudo:\n${get.map((each) => `  - ${each}`).join('\n')}`)
  const sudo = [...(keepOn() ? [] : ['staying on after a reboot']), ...(origin && !managed(store) && !await reachable(origin) ? [`a web server for ${origin}, if none passes it on yet`] : [])]
  if (sudo.length) console.log(`This needs sudo, so it is left to you, with the command, at the end:\n${sudo.map((each) => `  - ${each}`).join('\n')}`)

  startService()
  const end = Date.now() + 15_000
  let wrong
  do await wait(200); while ((wrong = await trouble(store)) && Date.now() < end)
  if (wrong) throw new Problem(`${wrong} See: journalctl --user -u ${UNIT} -n 30`)
  if (!isServiceActive()) throw new Problem('Another home base is running with this data, probably in a terminal. Stop that one, and run this again.')

  // From here on it works, and without the rest it still does.
  const said = await getParts(store)
  console.log(`Home base is running at ${origin ?? store.note('origin')}`)
  if (origin && managed(store)) console.log(`The address is ${managedWords(origin)}.`)
  if (inWindows()) console.log(WINDOW)
  for (const each of said) console.log(each)
  if (origin && claudeOn(store)) console.log('Whoever gets in there can do whatever your account can do on this machine. Without the Claude page: ./home-base claude off')
  // The passkey comes after this, by itself.
  const left = (await parts(store)).filter(({ name, fix }) => fix && name !== 'Passkey')
  if (left.length) console.log(`\nStill to do:\n${left.map(({ says, fix }, i) => `  ${i + 1}. ${says}:\n     ${fix}`).join('\n')}`)
  tidy()
}

const git = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  if (status !== 0) throw new Problem(`Not updated. git says: ${stderr.trim()}`)
  return stdout.trim()
}
const installAgain = () => spawnSync(join(root, 'home-base'), ['install'], { stdio: 'inherit' }).status === 0

const say = (text: string) => { console.log(text); return 0 }

/** Which version these files are: its number and, in a copy that comes from git, its commit. */
export function here(): string {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  if (!existsSync(join(root, '.git'))) return version
  // Also without git, which the service may not find, home base has to start.
  const { status, stdout } = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 5000 })
  return status === 0 ? `${version} ${stdout.trim()}` : version
}

/** `running`: what the one that runs now said that it is, or null. After an update that was cut off, that is not what is here. */
export async function update(store: Store, running: string | null, yes: boolean): Promise<number> {
  if (!existsSync(join(root, '.git'))) throw new Problem('This copy does not come from git. Put the new files in its place, and run: ./home-base install')
  git('fetch', '--quiet')
  const files = git('rev-parse', 'HEAD')
  const newest = git('rev-parse', '@{upstream}')
  if (files === newest && !newerNode() && (running === null || running === here())) {
    for (const each of [...await getParts(store), ...await newerClaude(store)]) console.log(each)
    return say('This is the newest version already.')
  }
  if (running !== null && !isServiceActive()) throw new Problem('Not updated. This home base runs in a terminal. Stop it there, and run this again.')
  if (running !== null && !yes) {
    const warning = 'Updating restarts home base. What Claude is doing now is cut off; Continue on the page goes on with that conversation.'
    if (!process.stdin.isTTY) throw new Problem(`${warning}\nNot updated yet. To do it: ./home-base update --yes`)
    console.log(warning)
    const ask = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await ask.question('Update now? (yes/no) ').finally(() => ask.close())
    if (!/^y(es)?$/i.test(answer.trim())) throw new Problem('Not updated.')
  }
  if (insideService()) {
    runApart(`home-base${suffix}-update`, ['update', '--yes'])
    return say(`The update goes on by itself, and home base restarts in a moment. What it said: journalctl --user -u home-base${suffix}-update`)
  }
  // From here in a session of its own, so that a lost connection does not cut it off halfway.
  if (!process.env.HOME_BASE_APART) {
    const { status, error } = spawnSync('setsid', ['--wait', join(root, 'home-base'), 'update', '--yes'], { stdio: 'inherit', env: { ...process.env, HOME_BASE_APART: '1' } })
    if (!error) return status ?? 1
  }
  // All that can fail without internet comes first. The new version then puts the packages in place itself.
  if (!prepare(git('show', `${newest}:package.json`), git('show', `${newest}:package-lock.json`))) throw new Problem('Not updated. Nothing was changed.')
  if (git('rev-list', '--count', `${newest}..HEAD`) !== '0') throw new Problem('Not updated. There are commits here that the newest version does not have.')
  // Whether changes of the person stand in the way: git would say so too, but only after home base was stopped.
  git('status', '--porcelain')
  git('read-tree', '-n', '-m', '-u', 'HEAD', newest)
  const note = { from: files === newest ? running?.split(' ')[1] ?? files : files, to: newest, data: store.folder }
  const lock = takeUpdate(1000)
  if (!lock) throw new Problem('Another update is going on.')
  try {
    copyNow(store.folder)
    if (change(note)) {
      dropNote()
      for (const each of await newerClaude(store)) console.log(each)
      return say(note.from === newest ? 'Updated.' : `Updated from ${note.from.slice(0, 7)} to ${newest.slice(0, 7)}.`)
    }
    // Back as a whole: the files, their packages and Node.js, and the data as they were.
    stopService()
    // SQLite warns against replacing a file that is open (https://sqlite.org/howtocorrupt.html).
    store.close()
    wayBack(note)
    throw new Problem(`The new version does not work here. ${installAgain() ? 'The one from before is back and running.' : `The files from before are back, but it does not run. See: journalctl --user -u ${UNIT} -n 30`}`)
  } finally {
    lock.release()
  }
}

/** Whether the new version runs. From the note on, an update that is cut off is undone at the next start. */
function change(note: Note): boolean {
  try {
    setNote(note)
    takeNode()
    git('merge', '--ff-only', '--quiet', note.to)
    return installAgain()
  } catch (error) {
    console.error((error as Error).message)
    return false
  }
}
/** Stops home base, and has a copy of its data before anything changes. If that fails, it goes on as before. */
function copyNow(folder: string): void {
  stopService()
  try {
    const lock = takeLock(folder, 5000)
    if (!lock) throw new Problem(`Something still uses the data, in ${folder}.`)
    try { copyData(folder) } finally { lock.release() }
  } catch (error) {
    console.error(`Not updated, because the data could not be copied first: ${(error as Error).message}`)
    throw new Problem(installAgain() ? 'Nothing was changed, and home base runs again.' : 'Nothing was changed, but home base does not start again. Run: ./home-base install')
  }
}
