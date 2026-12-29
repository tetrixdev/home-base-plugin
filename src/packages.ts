/**
 * The packages home base needs: fetched when they are missing, cut off, or not those of this version.
 * They are made ready in .next and then change places with the ones in use. So a download that fails
 * changes nothing, and after an update the ones from before are still there to go back to.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { takeLock } from './running.ts'
import { forceAll } from './whole-file.ts'

export const root = fileURLToPath(new URL('..', import.meta.url))
/**
 * A second home base under the same account, such as one to try a new version: the file .place in its folder
 * holds a word, and its service, data and workspace carry that word. Without the file it is the ordinary one.
 */
export const place = existsSync(join(root, '.place')) ? readFileSync(join(root, '.place'), 'utf8').trim() : null
if (place !== null && !/^[a-z0-9]{1,20}$/.test(place)) throw new Error(`One word of small letters and digits belongs in ${join(root, '.place')}, such as: test`)
/** What a name on this account ends with, so that two do not use the same. */
export const suffix = place === null ? '' : `-${place}`

const NEXT = join(root, '.next')
const LOCK = join(root, '.lock')

const read = (file: string) => readFileSync(join(root, file), 'utf8')
const listed = (text: string) => (JSON.parse(text) as { packages: Record<string, { version?: string; dev?: boolean; optional?: boolean }> }).packages

function complete(folder: string, lockfile: string): boolean {
  try {
    // npm writes this file last, so without it a download was cut off.
    const found = listed(readFileSync(join(folder, 'node_modules/.package-lock.json'), 'utf8'))
    return Object.entries(listed(lockfile)).every(([path, { version, dev, optional }]) => path === '' || dev || optional || found[path]?.version === version)
  } catch {
    return false
  }
}
/** Two at the same time would work in the same folder. */
function alone<T>(work: () => T): T {
  const lock = takeLock(LOCK, 180_000)
  try { return work() } finally { lock?.release() }
}

/** Makes the packages for this package-lock.json ready, without touching the ones in use. */
export const prepare = (manifest: string, lockfile: string): boolean =>
  complete(root, lockfile) || alone(() => ready(manifest, lockfile))
const ready = (manifest: string, lockfile: string) => complete(NEXT, lockfile) || download(manifest, lockfile)

function download(manifest: string, lockfile: string): boolean {
  console.error('Downloading the packages home base needs. This takes internet, and up to a minute the first time.')
  rmSync(NEXT, { recursive: true, force: true })
  mkdirSync(NEXT)
  writeFileSync(join(NEXT, 'package.json'), manifest)
  writeFileSync(join(NEXT, 'package-lock.json'), lockfile)
  // To the error output, so that what a command answers stays by itself.
  const { status, error } = spawnSync('npm', ['ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', '--fetch-retry-mintimeout=1000', '--fetch-retry-maxtimeout=3000'],
    { cwd: NEXT, stdio: ['ignore', 2, 2] })
  if (status === 0) return true
  rmSync(NEXT, { recursive: true, force: true })
  console.error((error as NodeJS.ErrnoException)?.code === 'ENOENT'
    ? `There is a Node.js here without npm, which home base needs to get its packages: ${process.execPath}\nInstall npm for it, or take it out of the PATH: then home base gets a Node.js of its own.`
    : 'The packages could not be downloaded. Is there internet, and room on the disk? Then run this again.')
  return false
}

/** Before anything else: the packages of the version that is here now. */
export function packages(): boolean {
  const lockfile = read('package-lock.json')
  // Looked at again when it is our turn: another one may just have done it.
  return complete(root, lockfile) || alone(() => {
    if (complete(root, lockfile)) return true
    if (!ready(read('package.json'), lockfile)) return false
    // Once they are in place they count as whole. The files of home base itself, just downloaded, come along.
    forceAll(root)
    const [here, next, was] = [join(root, 'node_modules'), join(NEXT, 'node_modules'), join(NEXT, 'was')]
    if (existsSync(here)) renameSync(here, was)
    renameSync(next, here)
    if (existsSync(was)) renameSync(was, next)
    else rmSync(NEXT, { recursive: true, force: true })
    return true
  })
}
/** Once it runs, the ones from before are not needed any more. Not while another one is busy there. */
export function tidy(): void {
  const lock = takeLock(LOCK, 0)
  if (lock) rmSync(NEXT, { recursive: true, force: true })
  rmSync(OLDER, { recursive: true, force: true })
  lock?.release()
}

/** A newer Node.js of our own, if `home-base` has laid one ready. Like the packages, it only changes places. */
const [OWN_NODE, NEWER, OLDER] = ['.node', '.node.next', '.node.old'].map((name) => join(root, name)) as [string, string, string]
export const newerNode = (): boolean => existsSync(NEWER)
export function takeNode(): void {
  if (!newerNode()) return
  rmSync(OLDER, { recursive: true, force: true })
  renameSync(OWN_NODE, OLDER)
  renameSync(NEWER, OWN_NODE)
}
export function nodeBack(): void {
  if (!existsSync(OLDER)) return
  rmSync(OWN_NODE, { recursive: true, force: true })
  renameSync(OLDER, OWN_NODE)
}
