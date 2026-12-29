/**
 * The conversations of the chat page, in a file of their own: what was said, in short what Claude
 * did, and what it asked. Claude keeps its own copy, which is what it goes on with; this one is
 * what the pages show. Everything is an item with a number for when it last changed, so a page
 * that was away asks for what is newer than what it has.
 */
import { chmodSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChatFile } from './chat-files.ts'
import type { Allowed } from './cards.ts'
import type { Mode } from './claude-stream.ts'

export interface Question { question: string; header: string; many: boolean; options: { label: string; description: string }[] }
export type Content =
  /** spoken: in a call. asked: Claude Code took it for a request there, and carried it out. waiting: not read by Claude yet; it reads it between two steps. unsent: does not go by itself any more. given: Claude was given it and has not said yet that it has it. unsure: home base stopped in between, so nobody knows. */
  | { kind: 'user'; text: string; files?: ChatFile[]; spoken?: true; asked?: true; state: 'waiting' | 'sent' | 'unsent'; given?: true; unsure?: true }
  | { kind: 'claude'; text: string; spoken?: true; state: 'writing' | 'done' | 'cut' }
  /** What Claude thought before it went on, as Claude sums it up itself. took: milliseconds, until `at`. */
  | { kind: 'thought'; text: string; took?: number; state: 'done' }
  /** card: the tool has a small page of its own to show, which is in the table `cards`. took: milliseconds that it was at work, without the wait for a person. */
  | { kind: 'tool'; title: string; claudeSays: string; detail: string; output: string; card?: string; took?: number; state: 'running' | 'done' | 'failed' | 'stopped' }
  /** helper: which one asks, if it is not Claude itself. */
  /** Shown by Claude: one HTML file, as it was then. Shown again it is the same item with another file. */
  | { kind: 'page'; title: string; path: string; files: ChatFile[]; state: 'done' }
  | { kind: 'ask'; title: string; claudeSays: string; detail: string; rule: string; helper?: string; questions: Question[]; state: 'open' | 'yes' | 'always' | 'no' | 'gone'; answers: string[] }
  /** again: messages that were cut off with this; one press sends them again. */
  // go: where the person can do something about it.
  | { kind: 'note'; text: string; again?: number[]; go?: 'terminal' }
  /** Claude misses a key of this name. It stays open when Claude ends, because entering it can take a while. */
  | { kind: 'key'; name: string; about: string; state: 'open' | 'done' | 'gone' }
  /** Handed over by Claude: a copy of what was at that path then. */
  | { kind: 'file'; path: string; files?: ChatFile[]; state: 'copying' | 'done' | 'failed'; why?: string }
  /** Taken back: pages remove it. */
  | { kind: 'gone' }
/** at: when it came, or was sent. One from before that was kept has none. */
export type Item = Content & { id: number; place: number; seq: number; at?: number }

export interface Conversation {
  id: string
  title: string
  folder: string
  /** Claude's own name for it, once it has one. */
  claudeId: string | null
  usedAt: number
  groupId: string
  archived: boolean
  /** Answered, and not looked at since. */
  news: boolean
  /** Which model answers, and how hard it thinks. Empty: not chosen here, so as the person has set it in Claude. 'default': Claude's own. */
  model: string
  effort: string
  /** Whether it asks first. Empty: not chosen here, so as the person has set it in Claude. */
  mode: Mode | ''
  /** Claude leads a team here. Chosen at its start, for good. */
  team: boolean
  /** The last thing Claude did here ended in a failure. */
  failed: boolean
}
/** What a tool shows of its own (MCP Apps): its page, and what that gets to show. */
export interface Card { server: string; tool: string; input: unknown; result: unknown; html: string }
export interface Choice { model: string; effort: string }
/** One that Claude Code offers. is: what it stands for now, as each answer names it. */
export interface Model { value: string; name: string; about: string; is: string; efforts: string[] }
/** Where words were found. No item: in the name. */
export interface Hit { conversation: string; title: string; group: string; archived: boolean; item: number | null; before: string; match: string; after: string }
/** away: put away by the person, with what is in it. */
export interface Group { id: string; name: string; away: boolean }
/** Deleted, and kept for a while. conversations: how many went with a group. until: when it is gone for good. */
export interface Thrown { id: string; name: string; group: boolean; conversations: number; at: number; until: number }
/** How long what was deleted can come back. */
export const KEPT = 30 * 24 * 3600_000
/** One stretch of work of a helper: it can be woken, and then has another. */
export interface Stretch {
  id: number
  /** Claude Code's own number for the helper, the same in all of its stretches. */
  helper: string
  /** Which kind of helper. */
  role: string
  title: string
  began: number
  ended: number | null
  /** cut: its process ended under it, so it can have done more than is known here. */
  how: 'works' | 'done' | 'failed' | 'stopped' | 'cut'
  /** What it said at the end, in its own words. */
  result: string
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL, title TEXT NOT NULL, folder TEXT NOT NULL,
    claude_id TEXT, used_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    key TEXT NOT NULL, place INTEGER NOT NULL, seq INTEGER NOT NULL,
    going INTEGER NOT NULL, content TEXT NOT NULL, UNIQUE (conversation_id, key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS by_place ON items (conversation_id, place);
  -- Beside the tables above, so that the version before this one can still use the file.
  CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, person_id TEXT NOT NULL, name TEXT NOT NULL, place INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS tabs (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups(id), place INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0, news INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE IF NOT EXISTS choices (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, model TEXT NOT NULL, effort TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS modes (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, mode TEXT NOT NULL) STRICT;
  -- Messages that Claude has and is not done with.
  CREATE TABLE IF NOT EXISTS answering (item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, conversation_id TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS teams (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE) STRICT;
  CREATE TABLE IF NOT EXISTS helpers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    helper TEXT NOT NULL, role TEXT NOT NULL, title TEXT NOT NULL, began INTEGER NOT NULL, ended INTEGER, how TEXT NOT NULL, result TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS by_conversation ON helpers (conversation_id, id);
  CREATE TABLE IF NOT EXISTS groups_away (group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE) STRICT;
  -- Deleted, and kept for a while: conversations and groups. with_group: it went with that one, and comes back with it.
  -- A version from before this one still shows them: conversations in the archive, groups as empty.
  CREATE TABLE IF NOT EXISTS thrown (id TEXT PRIMARY KEY, person_id TEXT NOT NULL, at INTEGER NOT NULL, with_group TEXT, was_archived INTEGER NOT NULL DEFAULT 0) STRICT;
  -- These stand in the file, so that they also hold while a version from before this one uses it. What comes to life there is
  -- not deleted any more, nor is the group it stands in; and what is really gone is not kept either.
  CREATE TRIGGER IF NOT EXISTS lives_new AFTER INSERT ON tabs BEGIN DELETE FROM thrown WHERE id IN (NEW.conversation_id, NEW.group_id); END;
  CREATE TRIGGER IF NOT EXISTS lives_again AFTER UPDATE OF archived, group_id ON tabs
    WHEN NEW.archived = 0 OR NEW.conversation_id NOT IN (SELECT id FROM thrown)
    BEGIN DELETE FROM thrown WHERE id IN (NEW.conversation_id, NEW.group_id); END;
  CREATE TRIGGER IF NOT EXISTS gone_conversation AFTER DELETE ON conversations BEGIN DELETE FROM thrown WHERE id = OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS gone_group AFTER DELETE ON groups BEGIN DELETE FROM thrown WHERE id = OLD.id; END;
  -- What went along with it stays deleted, and is told by itself from now on.
  CREATE TRIGGER IF NOT EXISTS alone_now AFTER DELETE ON thrown BEGIN UPDATE thrown SET with_group = NULL WHERE with_group = OLD.id; END;
  -- Only the names, so that a message that was still on its way does not bring one back.
  CREATE TABLE IF NOT EXISTS deleted (conversation_id TEXT PRIMARY KEY) STRICT;
  -- What Claude told last of what can be chosen, for before it runs.
  CREATE TABLE IF NOT EXISTS offers (person_id TEXT PRIMARY KEY, models TEXT NOT NULL) STRICT;
  -- The same page serves many cards, so it is kept once.
  CREATE TABLE IF NOT EXISTS card_pages (hash TEXT PRIMARY KEY, html TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS card_servers (person_id TEXT NOT NULL, name TEXT NOT NULL, is_now TEXT NOT NULL, PRIMARY KEY (person_id, name)) STRICT;
  CREATE TABLE IF NOT EXISTS cards (
    item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, server TEXT NOT NULL, tool TEXT NOT NULL,
    input TEXT NOT NULL, result TEXT NOT NULL, page TEXT NOT NULL REFERENCES card_pages(hash)
  ) STRICT;
`
/** Items looked through before others get their turn. */
const AT_A_TIME = 200
/** Without capitals and accents, letter for letter where that is possible. */
export const plainly = (text: string) => /^[\0-\x7f]*$/.test(text) ? text.toLowerCase() : text.normalize('NFC').toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '')
/** A message of a person as it stands now: with that it is no longer on its way, nor in doubt. */
export const turned = <T extends Item & { kind: 'user' }>({ given: _, unsure: __, ...rest }: T, state: 'waiting' | 'sent' | 'unsent') => ({ ...rest, state })
/** Not at its end yet, so it needs one if whatever was busy with it is gone. */
const going = (item: Content) =>
  item.kind === 'user' ? item.state === 'waiting' : item.kind === 'claude' ? item.state === 'writing'
    : item.kind === 'tool' ? item.state === 'running' : item.kind === 'file' ? item.state === 'copying' : (item.kind === 'ask' || item.kind === 'key') && item.state === 'open'

type Row = Record<string, any>
const toItem = (row: Row): Item => ({ ...JSON.parse(row.content), id: row.id, place: row.place, seq: row.seq })
const toConversation = (row: Row): Conversation =>
  ({ id: row.id, title: row.name || row.title, folder: row.folder, claudeId: row.claude_id, usedAt: row.used_at,
    groupId: row.group_id, archived: Boolean(row.archived), news: Boolean(row.news), failed: Boolean(row.failed), model: row.model ?? '', effort: row.effort ?? '', mode: row.mode ?? '', team: Boolean(row.team) })
const WITH_TABS = 'SELECT *, EXISTS (SELECT 1 FROM teams WHERE teams.conversation_id = conversations.id) AS team FROM conversations JOIN tabs ON tabs.conversation_id = conversations.id AND conversations.id NOT IN (SELECT thrown.id FROM thrown) LEFT JOIN choices ON choices.conversation_id = id LEFT JOIN modes ON modes.conversation_id = id'
/** Of the first group, until the person gives it another. */
const FIRST = 'General'

export class ChatRecord {
  #db: DatabaseSync
  #now: () => number
  #count: number

  constructor(folder: string, now: () => number) {
    const file = join(folder, 'chat.sqlite')
    this.#db = new DatabaseSync(file, { timeout: 5000, enableForeignKeyConstraints: true })
    chmodSync(file, 0o600)
    this.#now = now
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON; ${SCHEMA}`)
    this.#count = (this.#db.prepare('SELECT max(seq) AS n FROM items').get()?.n as number | null) ?? 0
    // Nothing is busy yet, so what was going on when home base last stopped has ended.
    // Claude may have read these or not. A person decides, so that nothing is done twice.
    for (const row of this.#db.prepare('SELECT * FROM items WHERE going > 0').all()) {
      const item = toItem(row)
      if (item.kind !== 'user' || !item.given) continue
      this.change(item, { ...turned(item, 'unsent'), unsure: true })
      // Also seen from another conversation.
      this.mark(String(row.conversation_id), 'failed', true)
    }
    for (const { id } of this.#db.prepare('SELECT DISTINCT conversation_id AS id FROM items WHERE going = 1').all()) {
      this.end(id as string, true)
      for (const item of this.going(id as string)) if (item.kind === 'file') this.change(item, { ...item, state: 'failed', why: 'Home base stopped before it was copied.' })
    }
    // Claude had these, and was not done.
    for (const { id, items } of this.#db.prepare('SELECT conversation_id AS id, json_group_array(item_id ORDER BY item_id) AS items FROM answering GROUP BY conversation_id').all()) this.#whole(() => {
      this.add(id as string, { kind: 'note', text: 'Home base stopped before Claude was done, so its work was cut off here. What Claude did already stays done. Nothing is sent again by itself.', again: JSON.parse(items as string) })
      this.mark(id as string, 'failed', true)
      this.answered(id as string)
    })
    // Until when is not known, but not long after the last that was kept of it.
    this.#db.exec(`UPDATE helpers SET how = 'cut', ended = max(began, coalesce((SELECT max(json_extract(content, '$.at')) FROM items WHERE items.conversation_id = helpers.conversation_id), 0)) WHERE ended IS NULL`)
    // From when a card did not say yet whose it is.
    this.#db.exec("UPDATE items SET content = json_set(content, '$.card', (SELECT server FROM cards WHERE item_id = id)) WHERE id IN (SELECT item_id FROM cards) AND json_type(content, '$.card') = 'true'")
    // From before there were groups.
    for (const { id, person_id } of this.#db.prepare('SELECT id, person_id FROM conversations WHERE id NOT IN (SELECT conversation_id FROM tabs) ORDER BY used_at').all())
      this.#tab(id as string, this.group(person_id as string).id)
  }
  close(): void {
    this.#db.close()
  }
  /** All of it or nothing, also when the power goes or the disk is full in between. */
  #whole<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      // On a full disk SQLite has already done it, and a second time would hide the real error.
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }
  /** The same, and on the disk before anybody is told. */
  surely<T>(work: () => T): T {
    this.#db.exec('PRAGMA synchronous = FULL')
    try { return this.#whole(work) } finally { this.#db.exec('PRAGMA synchronous = NORMAL') }
  }

  // --- conversations ---

  /** Last used first. */
  list(personId: string, archived = false): Conversation[] {
    return this.#db.prepare(`${WITH_TABS} WHERE person_id = ? AND archived = ? ORDER BY used_at DESC, place DESC`).all(personId, Number(archived)).map(toConversation)
  }
  /** Where the conversations of this person are, the one used last first. */
  folders(personId: string, most: number): string[] {
    return this.#db.prepare('SELECT folder FROM conversations WHERE person_id = ? GROUP BY folder ORDER BY max(used_at) DESC LIMIT ?').all(personId, most).map(({ folder }) => folder as string)
  }
  /** In the order of their tabs. */
  inGroup(groupId: string): Conversation[] {
    return this.#db.prepare(`${WITH_TABS} WHERE group_id = ? AND archived = 0 ORDER BY place`).all(groupId).map(toConversation)
  }
  conversation(personId: string, id: unknown): Conversation | null {
    const row = typeof id === 'string' && this.#db.prepare(`${WITH_TABS} WHERE id = ? AND person_id = ?`).get(id, personId)
    return row ? toConversation(row) : null
  }
  create(personId: string, id: string, title: string, folder: string, groupId: string): void {
    this.#db.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, NULL, ?)').run(id, personId, title, folder, this.#now())
    this.#tab(id, groupId)
  }
  #tab(id: string, groupId: string): void {
    this.#db.prepare('INSERT INTO tabs (conversation_id, group_id, place) VALUES (?, ?, (SELECT coalesce(max(place), 0) + 1 FROM tabs))').run(id, groupId)
  }
  /** An empty name: the one it got from its first message. */
  rename(id: string, name: string): void {
    this.#db.prepare('UPDATE tabs SET name = ? WHERE conversation_id = ?').run(name, id)
  }
  /** Also of one that is deleted and can still come back. */
  groupOf(id: string): string | null {
    return this.#db.prepare('SELECT group_id FROM tabs WHERE conversation_id = ?').get(id)?.group_id as string ?? null
  }
  /** To the end of another group. */
  move(id: string, groupId: string): void {
    this.#db.prepare('UPDATE tabs SET group_id = ?, place = (SELECT max(place) + 1 FROM tabs) WHERE conversation_id = ?').run(groupId, id)
  }
  /** Before another tab of the same group, or at the end. The places that they have are shared out anew. */
  place(id: string, groupId: string, before: unknown): void {
    const tabs = this.inGroup(groupId).map((one) => one.id).filter((one) => one !== id)
    const at = tabs.findIndex((one) => one === before)
    tabs.splice(at < 0 ? tabs.length : at, 0, id)
    const places = this.#db.prepare('SELECT place FROM tabs WHERE group_id = ? AND archived = 0 ORDER BY place').all(groupId).map(({ place }) => place!)
    tabs.forEach((one, i) => this.#db.prepare('UPDATE tabs SET place = ? WHERE conversation_id = ?').run(places[i]!, one))
  }
  mark(id: string, what: 'archived' | 'news' | 'failed', on: boolean): void {
    this.#db.prepare(`UPDATE tabs SET ${what} = ? WHERE conversation_id = ?`).run(Number(on), id)
  }
  /** Opened or spoken in: it is the one a page starts with. */
  used(id: string): void {
    this.#db.prepare('UPDATE conversations SET used_at = ? WHERE id = ?').run(this.#now(), id)
  }
  choose(id: string, { model, effort }: Choice): void {
    this.#db.prepare('INSERT OR REPLACE INTO choices VALUES (?, ?, ?)').run(id, model, effort)
  }
  setMode(id: string, mode: Mode): void {
    this.#db.prepare('INSERT OR REPLACE INTO modes VALUES (?, ?)').run(id, mode)
  }
  offers(personId: string): Model[] {
    const row = this.#db.prepare('SELECT models FROM offers WHERE person_id = ?').get(personId)
    return row ? JSON.parse(row.models as string) : []
  }
  keepOffers(personId: string, models: Model[]): void {
    this.#db.prepare('INSERT OR REPLACE INTO offers VALUES (?, ?)').run(personId, JSON.stringify(models))
  }
  setTeam(id: string): void {
    this.#db.prepare('INSERT OR IGNORE INTO teams VALUES (?)').run(id)
  }
  setClaudeId(id: string, claudeId: string | null): void {
    this.#db.prepare('UPDATE conversations SET claude_id = ? WHERE id = ?').run(claudeId, id)
  }
  wasDeleted(id: string): boolean {
    return this.goneForGood(id) || this.isThrown(id)
  }
  goneForGood(id: string): boolean {
    return this.#db.prepare('SELECT 1 FROM deleted WHERE conversation_id = ?').get(id) !== undefined
  }
  /** A conversation or a group that is deleted and can still come back. */
  isThrown(id: string): boolean {
    return this.#db.prepare('SELECT 1 FROM thrown WHERE id = ?').get(id) !== undefined
  }
  /** How many tabs of this group are closed. */
  closed(groupId: string): number {
    return Number(this.#db.prepare('SELECT count(*) AS n FROM tabs WHERE group_id = ? AND archived = 1 AND conversation_id NOT IN (SELECT id FROM thrown)').get(groupId)!.n)
  }
  /** When the last thing was said or done in it; before that was kept, or with nothing in it: when it was opened last. */
  lastAt({ id, usedAt }: Conversation): number {
    return Number(this.#db.prepare("SELECT json_extract(content, '$.at') AS at FROM items WHERE conversation_id = ? ORDER BY place DESC LIMIT 1").get(id)?.at) || usedAt
  }

  // --- deleted, and kept for a while ---

  /** Deleted, as the person sees it. */
  throwAway(personId: string, id: string, withGroup: string | null = null): void {
    this.#db.prepare('INSERT OR IGNORE INTO thrown SELECT conversation_id, ?, ?, ?, archived FROM tabs WHERE conversation_id = ?').run(personId, this.#now(), withGroup, id)
    // For a version from before this: there it is in the archive.
    this.mark(id, 'archived', true)
  }
  /** With all that is in it, closed ones too. Those that were deleted before it stay as they are. */
  throwGroupAway(personId: string, groupId: string): void {
    this.#whole(() => {
      for (const { id } of this.#allIn(groupId)) this.throwAway(personId, id, groupId)
      this.#db.prepare('INSERT OR IGNORE INTO thrown VALUES (?, ?, ?, NULL, 0)').run(groupId, personId, this.#now())
    })
  }
  #allIn(groupId: string): Conversation[] {
    return this.#db.prepare(`${WITH_TABS} WHERE group_id = ? ORDER BY place`).all(groupId).map(toConversation)
  }
  /** Newest first. What went with a group is told as a number of that group. */
  thrown(personId: string): Thrown[] {
    return this.#db.prepare(`SELECT thrown.id, thrown.at, groups.name AS group_name, coalesce(nullif(tabs.name, ''), title) AS name, (SELECT count(*) FROM thrown AS along WHERE along.with_group = thrown.id) AS along
      FROM thrown LEFT JOIN groups ON groups.id = thrown.id LEFT JOIN conversations ON conversations.id = thrown.id LEFT JOIN tabs ON tabs.conversation_id = thrown.id
      WHERE thrown.person_id = ? AND with_group IS NULL ORDER BY thrown.at DESC, thrown.rowid DESC`).all(personId)
      .map((row) => ({ id: String(row.id), name: String(row.group_name ?? row.name ?? ''), group: row.group_name !== null, conversations: Number(row.along), at: Number(row.at), until: Number(row.at) + KEPT }))
  }
  /** As it was. One whose group is not there any more goes to another. */
  bringBack(personId: string, id: string): void {
    this.#whole(() => {
      const rows = this.#db.prepare('SELECT id, was_archived FROM thrown WHERE person_id = ? AND (id = ? OR with_group = ?)').all(personId, id, id)
      for (const row of rows) this.#db.prepare('DELETE FROM thrown WHERE id = ?').run(row.id!)
      // Before it is marked as open: in a group that is deleted, that would bring back the group too.
      const conversation = this.conversation(personId, id)
      if (conversation && !this.groups(personId).some((group) => group.id === conversation.groupId)) this.move(id, this.group(personId).id)
      for (const row of rows) this.mark(String(row.id), 'archived', Boolean(row.was_archived))
    })
  }
  /** What is to go for good: this one with what went along, or all that was kept long enough. */
  toForget(personId: string, id: string | null): { conversations: string[]; groups: string[] } {
    const rows = this.#db.prepare(`SELECT id, id IN (SELECT id FROM groups) AS is_group FROM thrown WHERE person_id = ? AND ${id === null ? 'at < ?' : '? IN (id, with_group)'}`).all(personId, id ?? this.#now() - KEPT)
    return { conversations: rows.filter((row) => !row.is_group).map((row) => String(row.id)), groups: rows.filter((row) => row.is_group).map((row) => String(row.id)) }
  }
  /** Its conversations first. One that was deleted before the group and is still kept goes to another. */
  forgetGroup(personId: string, id: string): void {
    this.#whole(() => {
      if (!this.isThrown(id)) return
      this.#db.prepare('UPDATE tabs SET group_id = ? WHERE group_id = ?').run(this.group(personId).id, id)
      this.#db.prepare('DELETE FROM groups WHERE id = ?').run(id)
    })
  }
  remove(id: string): void {
    // Also of one that was gone already, before the triggers were there.
    this.#db.prepare('DELETE FROM thrown WHERE id = ?').run(id)
    this.#db.prepare('INSERT OR IGNORE INTO deleted VALUES (?)').run(id)
    this.#db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
    this.#db.exec('DELETE FROM card_pages WHERE hash NOT IN (SELECT page FROM cards)')
    // Or its words would stay in the file beside it for a while.
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  /** Ids of the files that messages hold: of one conversation, or of all. */
  files(id: string | null = null): Set<string> {
    const rows = this.#db.prepare(`SELECT DISTINCT json_extract(file.value, '$.id') AS id FROM items, json_each(items.content, '$.files') AS file WHERE ? IS NULL OR conversation_id = ?`).all(id, id)
    return new Set(rows.map((row) => row.id as string))
  }

  // --- helpers ---

  /** It begins, or goes on after it was woken. What was known of it stays, because a waking tells less. */
  helperBegins(conversationId: string, helper: string, role: string, title: string): Stretch {
    const last = this.#db.prepare('SELECT * FROM helpers WHERE conversation_id = ? AND helper = ? ORDER BY id DESC LIMIT 1').get(conversationId, helper) as Row | undefined
    if (last && last.ended === null) return last as Stretch
    this.#db.prepare("INSERT INTO helpers (conversation_id, helper, role, title, began, ended, how, result) VALUES (?, ?, ?, ?, ?, NULL, 'works', '')")
      .run(conversationId, helper, last?.role ?? role, last?.title ?? title, this.#now())
    return this.stretches(conversationId, 1).at(-1)!
  }
  /** Without a helper: all that are at work here. */
  helperEnds(conversationId: string, helper: string | null, how: Stretch['how'], result = ''): void {
    this.#db.prepare('UPDATE helpers SET ended = ?, how = ?, result = ? WHERE conversation_id = ? AND ended IS NULL AND (? IS NULL OR helper = ?)').run(this.#now(), how, result, conversationId, helper, helper)
  }
  /** The last ones and all that are at work, in the order in which they began. */
  stretches(conversationId: string, most: number): Stretch[] {
    return (this.#db.prepare('SELECT id, helper, role, title, began, ended, how, result FROM helpers WHERE conversation_id = ? AND (ended IS NULL OR id IN (SELECT id FROM helpers WHERE conversation_id = ? ORDER BY id DESC LIMIT ?)) ORDER BY id').all(conversationId, conversationId, most) as unknown as Stretch[])
  }
  /** Whether there is anything to look back on besides what was said. */
  hasWork(conversationId: string): boolean {
    return Boolean(this.#db.prepare(`SELECT EXISTS (SELECT 1 FROM helpers WHERE conversation_id = ?) OR EXISTS (SELECT 1 FROM items WHERE conversation_id = ? AND json_extract(content, '$.kind') = 'page') AS any`).get(conversationId, conversationId)?.any)
  }
  /** What Claude showed here, the newest first. */
  pages(conversationId: string): Item[] {
    return this.#db.prepare(`SELECT * FROM items WHERE conversation_id = ? AND json_extract(content, '$.kind') = 'page' ORDER BY place DESC LIMIT 50`).all(conversationId).map(toItem)
  }

  // --- groups of them ---

  groups(personId: string): Group[] {
    return this.#db.prepare('SELECT id, name, id IN (SELECT group_id FROM groups_away) AS away FROM groups WHERE person_id = ? AND id NOT IN (SELECT id FROM thrown) ORDER BY place').all(personId)
      .map(({ id, name, away }) => ({ id: String(id), name: String(name), away: Boolean(away) }))
  }
  /** The one asked for, or else the first; there is always one. */
  group(personId: string, id?: unknown): Group {
    const all = this.groups(personId)
    return all.find((one) => one.id === id) ?? all.find(({ away }) => !away) ?? all[0] ?? this.addGroup(personId, FIRST)
  }
  addGroup(personId: string, name: string): Group {
    const id = randomUUID()
    this.#db.prepare('INSERT INTO groups VALUES (?, ?, ?, (SELECT coalesce(max(place), 0) + 1 FROM groups))').run(id, personId, name)
    return { id, name, away: false }
  }
  renameGroup(id: string, name: string): void {
    this.#db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(name, id)
  }
  putGroupAway(id: string, away: boolean): void {
    this.#db.prepare(away ? 'INSERT OR IGNORE INTO groups_away VALUES (?)' : 'DELETE FROM groups_away WHERE group_id = ?').run(id)
  }
  /** Only an empty one: what is in the archive also belongs to a group. */
  removeGroup(id: string): boolean {
    return this.#db.prepare('DELETE FROM groups WHERE id = ? AND id NOT IN (SELECT group_id FROM tabs)').run(id).changes > 0
  }

  // --- items ---

  add(conversationId: string, given: Content, key: string = randomUUID()): Item {
    const content = { ...given, at: this.#now() }
    const count = ++this.#count
    const { lastInsertRowid } = this.#db.prepare('INSERT INTO items (conversation_id, key, place, seq, going, content) VALUES (?, ?, ?, ?, ?, ?)')
      .run(conversationId, key, count, count, Number(going(content)), JSON.stringify(content))
    return { ...content, id: Number(lastInsertRowid), place: count, seq: count }
  }
  /** Again at its end, if it only now happened. */
  change(item: Item, changed: Content, toEnd = false): Item {
    const { id: _, place: __, seq: ___, ...rest } = changed as Item
    const at = toEnd ? this.#now() : item.at
    const content = { ...rest, ...(at && { at }) }
    const seq = ++this.#count
    const place = toEnd ? seq : item.place
    this.#db.prepare('UPDATE items SET place = ?, seq = ?, going = ?, content = ? WHERE id = ?').run(place, seq, content.kind === 'user' && content.state === 'sent' && content.given ? 2 : Number(going(content as Content)), JSON.stringify(content), item.id)
    return { ...content, id: item.id, place, seq } as Item
  }
  /** On the disk before Claude gets it, or after a power cut nobody would know that it was given. */
  give(item: Item & { kind: 'user' }, changed: Content & { kind: 'user' }, toEnd: boolean): Item {
    return this.surely(() => this.change(item, { ...changed, given: true }, toEnd))
  }
  /** Claude has it, and works on it from now on. */
  taken(conversationId: string, item: Item & { kind: 'user' }, toEnd: boolean): Item {
    return this.#whole(() => {
      this.#db.prepare('INSERT OR IGNORE INTO answering VALUES (?, ?)').run(item.id, conversationId)
      return this.change(item, turned(item, 'sent'), toEnd)
    })
  }
  /** Claude is done with all that it had here, or a person knows why not. */
  answered(conversationId: string): void {
    this.#db.prepare('DELETE FROM answering WHERE conversation_id = ?').run(conversationId)
  }
  item(conversationId: string, id: unknown): Item | null {
    const row = typeof id === 'number' && this.#db.prepare('SELECT * FROM items WHERE id = ? AND conversation_id = ?').get(id, conversationId)
    return row ? toItem(row) : null
  }
  byKey(conversationId: string, key: string): Item | null {
    const row = this.#db.prepare('SELECT * FROM items WHERE conversation_id = ? AND key = ?').get(conversationId, key)
    return row ? toItem(row) : null
  }
  addCard(itemId: number, { server, tool, input, result, html }: Card): void {
    const hash = createHash('sha256').update(html).digest('hex')
    this.#db.prepare('INSERT OR IGNORE INTO card_pages VALUES (?, ?)').run(hash, html)
    this.#db.prepare('INSERT OR REPLACE INTO cards VALUES (?, ?, ?, ?, ?, ?)').run(itemId, server, tool, JSON.stringify(input ?? {}), JSON.stringify(result), hash)
  }
  cardServers(personId: string): Allowed {
    return {
      get: (name) => (this.#db.prepare('SELECT is_now FROM card_servers WHERE person_id = ? AND name = ?').get(personId, name) as Row | undefined)?.is_now ?? null,
      set: (name, is) => {
        this.#db.prepare('DELETE FROM card_servers WHERE person_id = ? AND name = ?').run(personId, name)
        if (is) this.#db.prepare('INSERT INTO card_servers VALUES (?, ?, ?)').run(personId, name, is)
      },
    }
  }
  card(conversationId: string, itemId: unknown): Card | null {
    const row = typeof itemId === 'number' && this.#db.prepare(`SELECT cards.*, html FROM cards JOIN items ON items.id = item_id
      JOIN card_pages ON hash = page WHERE item_id = ? AND conversation_id = ?`).get(itemId, conversationId) as Row | undefined
    return row ? { server: row.server, tool: row.tool, input: JSON.parse(row.input), result: JSON.parse(row.result), html: row.html } : null
  }
  /** What changed after `seq`, in order. */
  since(conversationId: string, seq: number): Item[] {
    return this.#db.prepare('SELECT * FROM items WHERE conversation_id = ? AND seq > ? ORDER BY place').all(conversationId, seq).map(toItem)
  }
  /** The last ones before `place`, in order. */
  before(conversationId: string, place: number, most: number): Item[] {
    return this.#db.prepare('SELECT * FROM items WHERE conversation_id = ? AND place < ? ORDER BY place DESC LIMIT ?').all(conversationId, place, most).map(toItem).reverse()
  }
  /** From the one a little before `id` to the end, in order: what a page needs to show it. */
  around(conversationId: string, id: number, before: number): Item[] {
    const place = this.item(conversationId, id)?.place ?? Number.MAX_SAFE_INTEGER
    return [...this.before(conversationId, place, before), ...this.#db.prepare('SELECT * FROM items WHERE conversation_id = ? AND place >= ? ORDER BY place').all(conversationId, place).map(toItem)]
  }
  /**
   * What was said that has all these words in it, newest first, names before that. Looked for in
   * all of it each time: an index would keep every word twice. Stops now and then for the others.
   */
  /** away: also what was put away, tabs and whole groups. */
  async *search(personId: string, words: string[], away = true): AsyncGenerator<Hit> {
    const groups = new Set(this.groups(personId).filter((group) => away || !group.away).map(({ id }) => id))
    const all = new Map([...this.list(personId), ...(away ? this.list(personId, true) : [])].filter(({ groupId }) => groups.has(groupId)).map((one) => [one.id, one]))
    const hit = ({ id, title, archived, groupId }: Conversation, item: number | null, text: string): Hit | null => {
      const plain = plainly(text)
      if (!words.every((word) => plain.includes(word))) return null
      // The same length as the text itself, unless letters fell apart: then the place is only about right.
      const at = plain.indexOf(words[0]!)
      const from = Math.max(0, at - 40)
      const to = at + words[0]!.length
      return { conversation: id, title, group: groupId, archived, item, before: (from ? '…' : '') + text.slice(from, at), match: text.slice(at, to), after: text.slice(to, to + 100) }
    }
    for (const one of all.values()) {
      const found = hit(one, null, one.title)
      if (found) yield found
    }
    let last = Number.MAX_SAFE_INTEGER
    for (;;) {
      const rows = this.#db.prepare(`SELECT id, conversation_id, json_extract(content, '$.text') AS text FROM items
        WHERE id < ? AND json_extract(content, '$.kind') IN ('user', 'claude') ORDER BY id DESC LIMIT ${AT_A_TIME}`).all(last) as Row[]
      if (!rows.length) return
      for (const { id, conversation_id, text } of rows) {
        const one = all.get(conversation_id)
        const found = one && hit(one, id, text)
        if (found) yield found
      }
      last = rows.at(-1)!.id
      await new Promise((next) => setImmediate(next))
    }
  }
  going(conversationId: string): Item[] {
    return this.#db.prepare('SELECT * FROM items WHERE conversation_id = ? AND going = 1 ORDER BY place').all(conversationId).map(toItem)
  }
  /** The conversations of this person where Claude asked for this key. */
  askedFor(personId: string, name: string): string[] {
    return this.#db.prepare("SELECT DISTINCT conversation_id FROM items JOIN conversations ON conversations.id = conversation_id WHERE going = 1 AND person_id = ? AND content ->> 'kind' = 'key' AND content ->> 'name' = ?").all(personId, name).map((row) => String(row.conversation_id))
  }
  /** Whatever was busy here is not any more, except copying a file and asking for a key, which do not need Claude. Returns what changed. */
  end(conversationId: string, waitingToo: boolean, except: number[] = []): Item[] {
    return this.going(conversationId).filter(({ id, kind }) => kind !== 'file' && kind !== 'key' && (waitingToo || kind !== 'user') && !except.includes(id)).map((item) => this.change(item,
      item.kind === 'user' ? turned(item, 'unsent') : item.kind === 'claude' ? { ...item, state: 'cut' }
        : item.kind === 'tool' ? { ...item, state: 'stopped' } : item.kind === 'ask' ? { ...item, state: 'gone' } : item))
  }
}
