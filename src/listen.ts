/**
 * How requests reach us. The rest of the program only knows the Listener interface, so a socket
 * held by systemd or a Unix socket behind a proxy can take the place of the localhost port.
 */
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import type { AddressInfo, ListenOptions } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { Problem } from './problems.ts'

export interface Handlers {
  handle: RequestListener
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void
}
export interface Listener {
  /** Starts passing on requests, and requests to become a live connection. */
  serve(app: Handlers): void
  close(): Promise<void>
}

/** Port 0 picks a free one. */
export async function localhostPort(port: number): Promise<Listener & { port: number }> {
  const first = await open({ host: '127.0.0.1', port })
  const actual = (first.address() as AddressInfo).port
  const servers = [first]
  try {
    // A browser may try either address for "localhost", so take both: otherwise another
    // account on this computer could answer on the one we left free.
    servers.push(await open({ host: '::1', port: actual }))
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'EADDRNOTAVAIL' && code !== 'EAFNOSUPPORT') {
      await closeAll(servers)
      throw error
    }
  }
  return { port: actual, ...asListener(servers) }
}

export const socketFolder = (dataFolder: string) => join(dataFolder, 'proxy')
export const SOCKET = 'web.sock'

/** The usual group number of a web server's worker in its container. */
const WORKER = 101
/** Makes the owner's chosen folder, or gives an existing one these rights. */
export const makeChosenFolder = (folder: string): string =>
  `sudo install -d -o ${userInfo().username} -g ${WORKER} -m 710 ${folder}`

/**
 * A folder of the owner's choice lies among those of their web server, where only an
 * administrator can make it. It has to be ours, for its group to pass through, and closed to
 * the rest: here nothing around it keeps other accounts out.
 */
export function checkChosenFolder(folder: string): void {
  const found = lstatSync(folder, { throwIfNoEntry: false })
  if (found?.isDirectory() && found.uid === process.getuid?.() && (found.mode & 0o017) === 0o010) return
  throw new Problem(`${folder} ${found ? 'does not have the right owner or rights' : 'is not there yet'}. Run this, and then this again:

  ${makeChosenFolder(folder)}

${WORKER} is the group of the web server's worker in its container. Another number? Use that.`)
}
/** The system's limit; beyond it the name would be cut off or refused without a reason. */
export function checkLength(folder: string): void {
  const path = join(folder, SOCKET)
  if (Buffer.byteLength(path) > 103) throw new Problem(`This path is too long for a socket: ${path}\nChoose a shorter folder (HOME_BASE_DATA is the one for the data).`)
}

/** Made before the proxy's container starts, or that makes it, as root. Never removed: the container holds on to it. */
export function makeSocketFolder(folder: string): void {
  mkdirSync(folder, { recursive: true })
  chmodSync(folder, 0o755)
}

/**
 * A socket in a folder that the proxy's container can see. The web server there has another
 * account, so the socket itself is open to all; what keeps other accounts of this machine out
 * is the private data folder around it, or else the rights of the chosen folder.
 * Only call this while holding the lock on the data folder: it replaces a socket left by a crash.
 */
export async function proxySocket(folder: string, chosen: boolean): Promise<Listener> {
  const path = join(folder, SOCKET)
  checkLength(folder)
  if (chosen) checkChosenFolder(folder)
  else makeSocketFolder(folder)
  rmSync(path, { force: true })
  // Open to all from the start. Changing its rights afterwards goes by name, and a web server that
  // may write here could have put a link to another file of ours there by then.
  const before = process.umask(0o111)
  const opening = open({ path })
  process.umask(before)
  return asListener([await opening])
}

export function open(where: ListenOptions): Promise<Server> {
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 16 * 1024 })
  return new Promise((done, fail) => server.once('error', fail).listen(where, () => done(server)))
}

export function asListener(servers: Server[]): Listener {
  return {
    serve: ({ handle, upgrade }) => { for (const server of servers) server.on('request', handle).on('upgrade', upgrade) },
    close: () => closeAll(servers),
  }
}

async function closeAll(servers: Server[]): Promise<void> {
  await Promise.all(servers.map((server) => new Promise<void>((done) => {
    server.close(() => done())
    server.closeAllConnections()
  })))
}
