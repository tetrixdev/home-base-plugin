/**
 * Where Claude Code cannot tell whether the machine is locked, such as on a server, it does nothing
 * that is asked aloud until the person turns on its setting "Voice requests while locked". It warns
 * about that there itself, and only takes it from a person at its own settings screen. So home base
 * opens that screen at the right line in the terminal page, and types nothing after that: the key
 * that turns it on is the person's.
 */

/** opening: not there yet. lost: it did not get there. Otherwise what stands on the screen. */
export type Setting = 'opening' | 'lost' | 'off' | 'on'

/** Calling has to be on for the setting to be listed. Claude does no work here. */
export const settingArgs = ['--settings', JSON.stringify({ voice: { enabled: true, mode: 'hold', autoSubmit: false }, disableAllHooks: true }), '--strict-mcp-config', '--tools', '']

/** What has to stand on its screen, and what is typed then. */
const STEPS: [RegExp, string][] = [
  [/^─{20,}.*\n❯[^]*?\n─{20,}/m, '/config'],
  [/^❯ \/config\s*$/m, '\r'],
  [/⌕/, 'voice'],
  [/⌕ voice[^]*Voice requests while locked/, '\x1b[B'],
]
/** The line is chosen, and a key would change it. */
const THERE = /space to (toggle|change|turn)/i
const LINE = /Voice requests while locked\s+(\S+)/
const PATIENCE = 20_000
const LOOK = 200

interface Terminal { shown(): Promise<string>; write(keys: string): void; goesOn(): boolean; typed(): boolean }

/** Goes to the line, unless somebody types, and tells what it says for as long as this Claude runs. */
export async function showSetting({ shown, write, goesOn, typed }: Terminal, tell: (now: Setting) => void): Promise<void> {
  const pause = (ms: number) => new Promise((next) => setTimeout(next, ms))
  const until = async (sees: RegExp) => {
    for (const end = performance.now() + PATIENCE; goesOn() && !typed() && performance.now() < end; await pause(100)) if (sees.test(await shown())) return true
    return false
  }
  let there = true
  for (const [sees, keys] of STEPS) {
    if (!(there = await until(sees))) break
    // Drawn whole, and typed letters are not taken together with what follows.
    await pause(300)
    if (!goesOn() || typed()) { there = false; break }
    write(keys)
  }
  if (there) there = await until(THERE)
  let now: Setting = 'opening'
  for (; goesOn(); await pause(LOOK)) {
    const says = LINE.exec(await shown())?.[1]
    const next: Setting = says === undefined ? (there || typed() ? now : 'lost') : /^(on|true|yes)$/i.test(says) ? 'on' : /^(off|false|no)$/i.test(says) ? 'off' : now
    if (next !== now) tell(now = next)
  }
}
