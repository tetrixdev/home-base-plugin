/** Draws a link as a QR code in the terminal, here and not at some service: the link gets someone in. */
import { encode } from 'uqr'

/** Two rows per line. With colours it is dark on light whatever the terminal's own are. */
export function qrText(text: string, colours: boolean): string {
  const rows = encode(text, { ecc: 'M', border: 4 }).data
  const lines: string[] = []
  for (let y = 0; y < rows.length; y += 2) {
    const line = rows[y]!.map((top, x) => {
      const bottom = rows[y + 1]?.[x] ?? false
      // The characters are the light part, for the usual light letters on a dark background.
      return top ? (bottom ? ' ' : '▄') : bottom ? '▀' : '█'
    }).join('')
    lines.push(colours ? `\x1b[38;5;231;48;5;16m${line}\x1b[0m` : line)
  }
  return lines.join('\n')
}
