/** What home base shows besides the devices: ways to talk to Claude. Each is a page and what answers it. */
import type { Section } from './app.ts'
import { ChatFiles, fileRoutes } from './chat-files.ts'
import { ChatRecord } from './chat-record.ts'
import { chat } from './chat.ts'
import { OwnFolders } from './own-folders.ts'
import { SoundPrograms } from './sound-programs.ts'
import type { Store } from './store.ts'
import { voice } from './voice.ts'
import { terminal, type Guarded } from './terminal.ts'

const file = (path: string) => new URL(import.meta.resolve(path))
const web = (path: string) => new URL(`../web/${path}`, import.meta.url)

export function sections(store: Store, given: Omit<Guarded, 'own'>, withChat: boolean, programs = new SoundPrograms(store.folder, given.env)): Section[] {
  const surroundings = { ...given, own: new OwnFolders(store, given.env) }
  const inTerminal = terminal(store, surroundings)
  const terminalPage: Section = {
    id: 'terminal',
    title: withChat ? 'Terminal' : 'Claude',
    frame: web('terminal/'),
    files: {
      'connection.js': web('connection.js'),
      'xterm.js': file('@xterm/xterm/lib/xterm.js'),
      'xterm.css': file('@xterm/xterm/css/xterm.css'),
      'fit.js': file('@xterm/addon-fit/lib/addon-fit.js'),
      'terminal.css': web('terminal/terminal.css'),
    },
    live: inTerminal,
  }
  if (!withChat) return [terminalPage]
  const record = new ChatRecord(store.folder, store.now)
  const files = new ChatFiles(store.folder, record, store.now)
  const inChat = chat(record, files, surroundings, inTerminal)
  return [{
    id: 'chat',
    title: 'Claude',
    frame: web('chat/'),
    files: {
      'connection.js': web('connection.js'),
      'markdown.js': web('chat/markdown.js'),
      'marked.js': new URL('marked.umd.js', file('marked')),
      'groups.js': web('chat/groups.js'),
      'list.js': web('chat/list.js'),
      'work.js': web('chat/work.js'),
      'pane.js': web('chat/pane.js'),
      'drafts.js': web('chat/drafts.js'),
      'find.js': web('chat/find.js'),
      'colours.js': web('chat/colours.js'),
      'reading.js': web('chat/reading.js'),
      'model.js': web('chat/model.js'),
      'folder.js': web('chat/folder.js'),
      'steady.js': web('steady.js'),
      'cards.js': web('chat/cards.js'),
      'dictate.js': web('chat/dictate.js'),
      'files.js': web('chat/files.js'),
      'files.css': web('chat/files.css'),
      'pane.css': web('chat/pane.css'),
      'chat.css': web('chat/chat.css'),
    },
    live: inChat,
    routes: fileRoutes(files),
    helpers: [{ id: 'voice', live: voice(store.folder, inChat, programs, surroundings), ours: true }],
  }, terminalPage]
}
