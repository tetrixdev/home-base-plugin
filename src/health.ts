/** Is it running, and does it answer? Asked from another process, the way a proxy would. */
import { request } from 'node:http'
import { join } from 'node:path'
import { SOCKET, socketFolder } from './listen.ts'
import { isRunning } from './running.ts'
import { address, chosenFolder } from './settings.ts'
import type { Store } from './store.ts'

/** What is wrong, or null. */
export async function trouble(store: Store): Promise<string | null> {
  const origin = store.note('origin')
  if (!isRunning(store.folder) || !origin) return 'Home base is not running.'
  const { host, port } = new URL(origin)
  const own = address(store) !== null
  if (own ? origin !== address(store) : origin.startsWith('https:')) return `Home base is running at ${origin}, and needs a restart for its new address.`
  const where = own ? { socketPath: join(chosenFolder(store) ?? socketFolder(store.folder), SOCKET) } : { host: '127.0.0.1', port }
  const status = await new Promise<number | string>((done) => {
    const asked = request({ ...where, path: '/api/state', headers: { Host: host, ...(own && { 'X-Real-IP': '127.0.0.1' }) }, timeout: 3000 }, (res) => { res.resume(); done(res.statusCode!) })
    asked.on('timeout', () => { done('no answer'); asked.destroy() })
    asked.on('error', (error) => done((error as NodeJS.ErrnoException).code ?? 'no answer')).end()
  })
  return status === 200 ? null : `Home base is running but does not answer (${status}).`
}

/** Whether the address leads here. From this machine, so a visitor from elsewhere can still differ. */
export async function reachable(origin: string): Promise<boolean> {
  try {
    const answer = await fetch(`${origin}/api/state`, { signal: AbortSignal.timeout(5000), redirect: 'error' })
    return (await answer.json()).localOnly === false
  } catch {
    return false
  }
}
