// @ts-nocheck
/**
 * Containers for other people, to look at on your own computer: a home base of its own, with made-up people and pretended
 * containers. Claude is a stand-in that knows "people" and "add NAME". Nothing outside a temporary folder changes.
 *
 *     node containers/tests/show.ts        Ctrl+C takes it away again
 */
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { start } from '../../tests/helpers.ts'

const DEMO = fileURLToPath(new URL('demo.py', import.meta.url)), PORT = 8320, WINDOW = 8330
const ends = []
const home = await start({ after: (end) => ends.unshift(end) }, { chat: true, port: PORT, env: { HBC_DEMO: DEMO } })
const demo = spawn('python3', [DEMO], { env: { ...process.env, CACHE: join(homedir(), '.cache/hbc-test'), HOME: home.userHome, HOME_BASE_DATA: home.folder, PORT: String(WINDOW), MAKING: '12', PEOPLE: 'Anna,Bram' }, stdio: ['ignore', 'pipe', 'inherit'] })
ends.unshift(() => demo.kill())
const stop = async () => { for (const end of ends.splice(0)) await end(); process.exit() }
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop)
demo.on('exit', stop)
createInterface(demo.stdout).once('line', () => console.log(`
Open:  ${home.site.origin}/#setup=${home.newLink()}

1. Make a passkey, as on a real server.
2. Say "hello" to Claude. Then: Conversations, Outside tools, hbc, May show cards. That is needed once.
3. Say "people", or "add Zoë", and press what it made. Approving opens the small window at http://localhost:${WINDOW}.

Ctrl+C here takes everything away.`))
