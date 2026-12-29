/** Runs the real command, for the tests. */
import { spawn } from 'node:child_process'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

const command = fileURLToPath(new URL('../home-base', import.meta.url))

/** Also when the tests are stopped halfway. */
export const ENDS_WITH_US = ['--pdeathsig', 'TERM']

/** Runs ./home-base, either plainly (as Claude would) or in an imitated terminal. */
export function cli(t: TestContext, folder: string, args: string, { terminal = false, input = '', port = 0, at = command, more: extra = {} as Record<string, string> } = {}) {
  const env = { ...process.env, HOME_BASE_DATA: folder, HOME_BASE_PORT: String(port), HOME_BASE_TEST_PID: String(process.pid), ...extra }
  const child = terminal
    ? spawn('setpriv', [...ENDS_WITH_US, 'script', '-qec', `'${at}' ${args}`, '/dev/null'], { env, timeout: 60_000 })
    : spawn('setpriv', [...ENDS_WITH_US, at, ...args.split(' ').filter(Boolean)], { env, timeout: 60_000 })
  t.after(() => { child.kill('SIGKILL') })
  let output = ''
  const waiting: (() => void)[] = []
  const more = (data: Buffer) => { output += data; waiting.splice(0).forEach((go) => go()) }
  child.stdout.on('data', more)
  child.stderr.on('data', more)
  if (!terminal) child.stdin.end()
  const ended = new Promise<number | null>((done) => child.on('close', (code) => { done(code); more(Buffer.alloc(0)) }))
  return {
    child, ended,
    output: () => output,
    async sees(pattern: RegExp): Promise<string> {
      while (!pattern.test(output)) {
        if (child.exitCode !== null) throw new Error(`ended without ${pattern}: ${output}`)
        await new Promise<void>((go) => waiting.push(go))
      }
      if (input) child.stdin.write(input)
      return output.match(pattern)![0]
    },
  }
}
/** Started without a terminal it shows no link, so ask for one once it runs. */
export async function askLink(t: TestContext, folder: string, running: ReturnType<typeof cli>, pattern = LINK): Promise<string> {
  await running.sees(/To set up a passkey, run this/)
  return cli(t, folder, 'link').sees(pattern)
}
export const LINK = /http:\/\/localhost:\d+\/#setup=[\w-]{43}/
