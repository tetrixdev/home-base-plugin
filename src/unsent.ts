/**
 * What tools answered in a conversation and Claude has not read yet: what comes after Claude's last
 * words in the file where Claude Code keeps it. After a stop by our own hook, that would go along
 * with the next message. What Claude has read before is of no concern here: it is out already.
 */
import { open } from 'node:fs/promises'

const STEP = 1024 * 1024
/** Further back than this we do not look. */
const MOST = 64 * STEP

export async function unsent(path: string): Promise<unknown[]> {
  // A new conversation has none yet.
  const file = await open(path).catch(() => null)
  if (!file) return []
  try {
    const { size } = await file.stat()
    for (let length = Math.min(STEP, size); ; length = Math.min(length * 4, size, MOST)) {
      const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length)
      const lines = buffer.toString().split('\n')
      // The first one is only half there.
      if (length < size) lines.shift()
      /** Certainly not read, and perhaps not: that depends on what comes before it. */
      const [unread, perhaps]: [unknown[], unknown[]] = [[], []]
      let newest: string | undefined
      for (const line of lines.toReversed()) {
        let entry
        try { entry = JSON.parse(line) } catch { continue }
        if (entry?.isSidechain) continue
        // Written by Claude Code itself, so no sign that Claude read anything.
        if (entry?.type === 'assistant' && (entry.isApiErrorMessage || entry.message?.model === '<synthetic>')) continue
        if (entry?.type === 'assistant') {
          newest ??= String(entry.message?.id)
          if (String(entry.message?.id) !== newest) return unread
          // One message with several tools is several lines, with answers in between. What comes after its first line, it has not read.
          unread.push(...perhaps.splice(0))
        }
        if (entry?.type === 'user' && Array.isArray(entry.message?.content))
          for (const part of entry.message.content) if (part?.type === 'tool_result') perhaps.push(part.content)
      }
      if (length === size || length === MOST) return newest === undefined ? perhaps : unread
    }
  } finally {
    await file.close()
  }
}
