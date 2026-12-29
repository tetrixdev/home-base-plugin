/** The `claude` program on this machine: where it is and how to start it. It is never changed, and its login is never read. */
import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { TOLD } from './for-claude.ts'
import { place } from './packages.ts'

/** Settings for one Claude, besides those of the person. */
export interface Settings { env: Record<string, string>; hooks: Record<string, object[]> }
export type Env = Record<string, string | undefined>

export const homeOf = (env: Env) => env.HOME || homedir()

/** Looked up each time, so that installing it is noticed without a restart. */
export function findClaude(env: Env): string | null {
  // The installer's own place, for when it was installed after we were started.
  const folders = [...(env.PATH ?? '').split(delimiter).filter((folder) => folder.startsWith('/')), join(homeOf(env), '.local/bin')]
  for (const folder of folders) {
    const file = join(folder, 'claude')
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch { /* not here */ }
  }
  return null
}

/** Asks claude itself, and looks only at yes or no. Null when it does not say. */
export function isSignedIn(file: string, env: Env): Promise<boolean | null> {
  return new Promise((done) => {
    const child = spawn(file, ['auth', 'status'], { env: claudeEnv(env), stdio: 'ignore', timeout: 5000, cwd: homeOf(env) })
    child.on('error', () => done(null))
    child.on('exit', (code) => done(code === 0 ? true : code === 1 ? false : null))
  })
}

/**
 * Without a flag about permissions: whether claude asks before it does something is the person's own
 * setting in claude, and by default it may not. Claude is asked to write in
 * `report` which conversation it is in, each time that changes (also by /clear and /resume).
 */
export const claudeArgs = (goOn: string | null, report: string, { hooks, ...more }: Settings) => {
  const hook = { type: 'command', command: '/bin/sh', args: ['-c', 'cat > "$0.new" && mv "$0.new" "$0"', report] }
  return [...(goOn ? ['--resume', goOn] : []), '--settings', JSON.stringify({ ...more, hooks: { ...hooks, SessionStart: [{ hooks: [hook] }] } }), '--append-system-prompt', TOLD]
}
/** The conversation Claude was last in, if anything was said: only then does Claude keep it. */
export function lastConversation(report: string): string | null {
  try {
    const { session_id: id, transcript_path: kept } = JSON.parse(readFileSync(report, 'utf8'))
    return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) && existsSync(kept) ? id : null
  } catch {
    return null
  }
}

/** Our own surroundings, minus what describes the terminal or the Claude session that home base itself was started from. */
export function claudeEnv(env: Env): Record<string, string> {
  const startedByClaude = env.CLAUDECODE !== undefined
  const drop = (name: string) =>
    /^(HOME_BASE_.*|TERM_PROGRAM.*|TMUX.*|STY|WT_.*|VTE_VERSION|VSCODE_.*|COLUMNS|LINES|SSH_TTY)$/.test(name) ||
    (startedByClaude && /^(CLAUDE.*|AI_AGENT)$/.test(name) && name !== 'CLAUDE_CONFIG_DIR')
  const kept = Object.entries(env).filter((pair): pair is [string, string] => pair[1] !== undefined && !drop(pair[0]))
  // Claude Code belongs to the account, so only the ordinary home base may let it update.
  return { ...Object.fromEntries(kept), TERM: 'xterm-256color', COLORTERM: 'truecolor', ...(place !== null && { DISABLE_UPDATES: '1' }) }
}
