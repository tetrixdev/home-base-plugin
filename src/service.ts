/** Keeping home base running, as a service of the person's own account (systemd). */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir, release, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { findClaude } from './claude.ts'
import { root, suffix } from './packages.ts'
import { Problem } from './problems.ts'
import { forceAll, writeWhole } from './whole-file.ts'

export const UNIT = `home-base${suffix}.service`

/** After `sudo` or in a container nobody says where the account's own service manager is. */
const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid!()}` }
const call = (command: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(command, args, { env, encoding: 'utf8', timeout: 30_000 })
  return { ok: status === 0, said: `${stdout ?? ''}${stderr ?? ''}`.trim() }
}
const systemctl = (...args: string[]) => call('systemctl', '--user', ...args)

const quoted = (text: string) => `"${text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`

const unitFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user', UNIT)

/** The settings the service was made with, so that every later command is about that same home base. */
export function installedWith(): Record<string, string> {
  if (!existsSync(unitFile())) return {}
  const lines = readFileSync(unitFile(), 'utf8').matchAll(/^Environment="(HOME_BASE_\w+)=(.*)"$/gm)
  return Object.fromEntries([...lines].map(([, name, value]) => [name!, value!.replaceAll('%%', '%').replace(/\\(.)/g, '$1')]))
}

/** The folder of another home base that has this service, as long as it is there. Null: it is ours, or free. */
export function servesOther(): string | null {
  if (!existsSync(unitFile())) return null
  // Also one made by hand: without quotes, and perhaps without `start`.
  const written = /^ExecStart=("?)(.*?)\1(?: start)?$/m.exec(readFileSync(unitFile(), 'utf8'))?.[2]
  const program = written?.replaceAll('$$', '$').replaceAll('%%', '%').replace(/\\(.)/g, '$1')
  if (!program || !existsSync(program)) return null
  const folder = dirname(realpathSync(program))
  return folder === realpathSync(root) ? null : folder
}

function unit(): string {
  const claude = findClaude(process.env)
  // Claude works with this PATH too. Its installer puts it in .local/bin.
  const path = new Set([dirname(process.execPath), ...(claude ? [dirname(claude)] : []), join(homedir(), '.local/bin'), '/usr/local/bin', '/usr/bin', '/bin'])
  const { HOME_BASE_DATA: data, HOME_BASE_PORT: port } = process.env
  const settings = [`PATH=${[...path].join(':')}`, ...(data ? [`HOME_BASE_DATA=${resolve(data)}`] : []), ...(port ? [`HOME_BASE_PORT=${port}`] : [])]
  return `[Unit]
Description=Home base${suffix && ` (${suffix.slice(1)})`}

[Service]
ExecStart=${quoted(join(root, 'home-base')).replaceAll('$', '$$$$')} start
${settings.map((each) => `Environment=${quoted(each)}`).join('\n')}
Restart=on-failure
RestartSec=5
KillMode=mixed
TimeoutStopSec=15

[Install]
WantedBy=default.target
`
}

/** Makes or renews the service and starts it. */
export function startService(): void {
  const { ok, said } = systemctl('show-environment')
  if (!ok) throw new Problem(`Home base is ready, but this account has no service manager (systemd) to keep it running${said ? `: ${said.split('\n')[0]}` : '.'}
Logged in with "su" or "sudo"? Then an administrator runs this once, and you run this again:  sudo loginctl enable-linger ${userInfo().username}
No systemd at all? Start it yourself:  ./home-base`)
  const file = unitFile()
  const text = unit()
  mkdirSync(dirname(file), { recursive: true })
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeWhole(file, text, 0o644)
  for (const step of [['daemon-reload'], ['enable', UNIT], ['restart', UNIT]]) {
    const done = systemctl(...step)
    if (!done.ok) throw new Problem(`The service could not be started: ${done.said}`)
  }
  // What systemd itself wrote, so that it also starts after a power cut just now.
  forceAll(dirname(file))
}
/** Until the next start. It ends once nothing of it runs any more. */
export function stopService(): void {
  const { ok, said } = systemctl('stop', UNIT)
  if (!ok) throw new Problem(`The service could not be stopped: ${said}`)
}
export const isServiceActive = () => systemctl('is-active', UNIT).ok

/** Linux inside Windows. Windows stops all of it some seconds after its last window closes, also what should stay on (seen after 19 s). */
export const inWindows = (): boolean => /microsoft/i.test(release())
/** Also without anyone logged in, and after a reboot. */
export const staysOn = (): boolean => call('loginctl', 'show-user', userInfo().username, '--property=Linger', '--value').said === 'yes'
/** False when only an administrator can say so. */
export const keepOn = (): boolean => staysOn() || call('loginctl', 'enable-linger', userInfo().username).ok

/** Claude on our own page can run a command too, and a restart of the service would end that halfway. */
export function insideService(): boolean {
  try { return readFileSync('/proc/self/cgroup', 'utf8').includes(`/${UNIT}`) } catch { return false }
}
export function runApart(name: string, args: string[]): void {
  const { ok, said } = call('systemd-run', '--user', '--collect', `--unit=${name}`, `--setenv=PATH=${process.env.PATH}`, join(root, 'home-base'), ...args)
  if (!ok) throw new Problem(`This could not be started: ${said}`)
}
