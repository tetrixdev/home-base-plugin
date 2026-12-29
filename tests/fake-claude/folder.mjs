/** The question about the folder, as the real one (2.1.358) draws it, with "No" chosen first. */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function folderQuestion(/** @type {boolean} */ yes) {
  const cols = process.stdout.columns
  const here = process.cwd()
  // In a repository it asks about all of that.
  const all = existsSync(join(dirname(here), '.git'))
  const path = (all ? dirname(here) : here).match(new RegExp(`.{1,${cols - 4}}`, 'g')) ?? []
  return ['', '─'.repeat(cols), all ? ' Trust this repository and your home folder?' : ' Trust this folder?', '',
    ...path.map((line) => path.length > 1 ? ` │ ${line}` : ` ${line}`), ...(all ? ['', ` Opened from ${here}`] : []), '',
    ' Files here can run code without asking. Learn more', '',
    ` ${yes ? ' ' : '❯'} No, exit`, ` ${yes ? '❯' : ' '} Yes, I trust this ${all ? 'repository and my home folder' : 'folder'}`, '',
    ' enter to confirm · esc to cancel', ''].join('\r\n')
}
