/**
 * Starts a program in a terminal of its own, held by a small process of its own. The terminal
 * library can go on writing to a file number after closing it, and by then that number can be
 * another file: in home base, the data file or somebody's connection. In that process there is
 * nothing else to write to, and it ends with the program.
 */
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export interface Start {
  file: string
  args: string[]
  folder: string
  env: Record<string, string>
  /** For the files the program makes. Ours is stricter, and would be passed on otherwise. */
  umask: number
  cols: number
  rows: number
}
export type Order = { start: Start } | { write: string } | { cols: number; rows: number } | { hold: boolean } | { stop: true }
export type Report = { data: string } | { ended: true } | { failed: string }

export interface Running {
  write(data: string): void
  resize(cols: number, rows: number): void
  /** Holds the program back while its output is not wanted yet. */
  pause(): void
  resume(): void
  /** Asks it to end, and ends it after a few seconds. From here on nothing typed reaches it. */
  stop(): void
}

/** Milliseconds a program gets to end by itself. */
export const PATIENCE = 4000

export function startInTerminal(start: Start, output: (data: string) => void, ended: () => void): Running {
  // Detached, or Ctrl+C for home base would end it at once, and with it the program.
  const holder = fork(fileURLToPath(new URL('./pty-process.ts', import.meta.url)), {
    cwd: '/', env: {}, execArgv: [], detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
  })
  let open = true
  let held = false
  let giveUp: NodeJS.Timeout | undefined
  const tell = (order: Order) => { if (open && holder.connected) holder.send(order, () => { /* gone meanwhile: nothing to tell */ }) }
  const end = () => {
    if (!open) return
    open = false
    clearTimeout(giveUp)
    ended()
  }
  holder.on('message', (report: Report) => {
    if ('data' in report) return output(report.data)
    if ('failed' in report) console.error('The process with a terminal failed:', report.failed)
    end()
  })
  // After all it said has been read. Also when it ended without a word.
  holder.on('disconnect', end)
  holder.on('error', (error) => {
    console.error('The process with a terminal failed:', error.message)
    end()
  })
  tell({ start })
  let stopped = false
  const hold = (value: boolean) => {
    if (held !== value) tell({ hold: held = value })
  }
  return {
    write: (data) => { if (!stopped) tell({ write: data }) },
    resize: (c, r) => { if (!stopped) tell({ cols: c, rows: r }) },
    pause: () => hold(true),
    resume: () => hold(false),
    stop() {
      if (stopped) return
      stopped = true
      tell({ stop: true })
      // It does this itself in time, unless it hangs. Its terminal ends with it.
      giveUp = setTimeout(() => holder.kill('SIGKILL'), PATIENCE + 1000)
    },
  }
}
