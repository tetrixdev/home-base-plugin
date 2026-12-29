/** Commands in a small server of their own: see fake-server/world.sh. */
import { spawn, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NGINX } from './nginx.ts'

export const CADDY = process.env.HOME_BASE_TEST_CADDY ?? join(homedir(), '.cache/home-base-test-caddy/caddy')
const root = fileURLToPath(new URL('..', import.meta.url))
const script = fileURLToPath(new URL('fake-server/world.sh', import.meta.url))
const cornered = spawnSync('unshare', ['-U', '--map-current-user', '--keep-caps', '-n', '-m', '-p', '-f', 'true']).status === 0
export const noWorld = cornered ? null : 'this machine gives no closed-off corner (unshare)'

/** Gives all that was said. */
export const world = (place: string, commands: string) => new Promise<string>((done) => {
  const child = spawn('sh', [script, place, NGINX, `cd '${root}'; ${commands}`],
    { env: { CADDY_PROGRAM: CADDY, PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin` }, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { said += data })
  child.on('close', () => done(said))
})
