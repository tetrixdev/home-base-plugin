/**
 * Holds one terminal with one program, in a process of its own: see pty.ts. The only file that
 * knows the library for it. Opens nothing else, and ends when the program has ended.
 */
import { spawn, type IPty } from 'node-pty'
import { PATIENCE, type Order, type Report, type Start } from './pty.ts'

/** Output that is still on its way to home base. */
const MAX_WAITING = 1024 * 1024

let pty: IPty | undefined
let force: NodeJS.Timeout | undefined
let waiting = 0
let held = false

const report = (message: Report, sent?: () => void) => {
  if (process.connected) process.send!(message, undefined, undefined, sent)
  else sent?.()
}
const flow = () => { if (held || waiting > MAX_WAITING) pty?.pause(); else pty?.resume() }

function start({ file, args, folder, env, umask, cols, rows }: Start): void {
  // Passed on to the program. The library itself sees to it that nothing else we have open is.
  process.umask(umask)
  pty = spawn(file, args, { cwd: folder, env, cols, rows, name: 'xterm-256color' })
  pty.onData((data) => {
    waiting += data.length
    flow()
    report({ data }, () => { waiting -= data.length; flow() })
  })
  pty.onExit(() => report({ ended: true }, () => process.exit()))
}
function stop(): void {
  if (!pty) process.exit()
  if (force) return
  // The program leads its own group, so what it started and did not detach goes along.
  const signal = (name: NodeJS.Signals) => { try { process.kill(-pty!.pid, name) } catch { /* already gone */ } }
  signal('SIGHUP')
  force = setTimeout(() => signal('SIGKILL'), PATIENCE)
}

process.on('message', (order: Order) => {
  if ('start' in order) start(order.start)
  else if ('write' in order) pty?.write(order.write)
  // Fails when the program has just ended.
  else if ('cols' in order) try { pty?.resize(order.cols, order.rows) } catch { /* nothing to resize */ }
  else if ('hold' in order) { held = order.hold; flow() }
  else stop()
})
// Home base is gone, also when it crashed.
process.on('disconnect', () => {
  // A paused terminal would never report that the program ended.
  held = false
  flow()
  stop()
})
process.on('uncaughtException', (error) => report({ failed: error.message }, () => process.exit(1)))
