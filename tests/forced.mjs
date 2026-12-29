// @ts-nocheck
/** Loaded before home base (NODE_OPTIONS): writes down each file that it wrote and did not force to the disk. For power-cut.test.ts. */
import child from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'

const log = process.env.FORCED_LOG
let busy = false
const say = (how, ...paths) => { if (busy) return; busy = true; try { real.appendFileSync(log, `${JSON.stringify([how, ...paths.map((path) => resolve(String(path)))])}\n`) } finally { busy = false } }
const real = { ...fs }, names = new Map()
const path = (target) => typeof target === 'number' ? names.get(target) : target instanceof URL ? target.pathname : target
fs.openSync = (at, flags = 'r', ...more) => { const file = real.openSync(at, flags, ...more); names.set(file, String(path(at))); if (/[wa+]/.test(String(flags))) say('wrote', path(at)); return file }
fs.closeSync = (file) => { names.delete(file); return real.closeSync(file) }
for (const name of ['writeFileSync', 'appendFileSync', 'writeSync']) fs[name] = (at, ...more) => { const to = path(at), done = real[name](at, ...more); if (to) say('wrote', to); return done }
fs.copyFileSync = (from, to, ...more) => { const done = real.copyFileSync(from, to, ...more); say('wrote', to); return done }
for (const name of ['fsyncSync', 'fdatasyncSync']) fs[name] = (file) => { const done = real[name](file); if (names.get(file)) say('forced', names.get(file)); return done }
fs.renameSync = (from, to) => { const done = real.renameSync(from, to); say('renamed', from, to); return done }
const spawnSync = child.spawnSync
child.spawnSync = (file, args, ...more) => { const done = spawnSync(file, args, ...more); if (file === 'sync') say('all', args?.at(-1)); return done }
syncBuiltinESMExports()
