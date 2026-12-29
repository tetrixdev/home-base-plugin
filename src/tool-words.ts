/** What Claude wants to do or did, in words for a person. The detail is what counts: it is exactly what Claude asked for. */
import type { Question } from './chat-record.ts'

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const lines = (mark: string, value: unknown) => text(value).split('\n').map((line) => mark + line).join('\n')

type Input = Record<string, any>
const WORDS: Record<string, (input: Input) => [title: string, detail: string, claudeSays?: string]> = {
  Bash: (i) => ['Run a command', text(i.command), text(i.description)],
  Read: (i) => ['Read a file', text(i.file_path)],
  Write: (i) => ['Write a file', `${text(i.file_path)}\n\n${text(i.content)}`],
  Edit: (i) => [i.replace_all ? 'Change a file, everywhere this occurs' : 'Change a file', `${text(i.file_path)}\n\n${lines('- ', i.old_string)}\n${lines('+ ', i.new_string)}`],
  Glob: (i) => ['Look for files', [i.pattern, i.path].map(text).filter(Boolean).join('  in  ')],
  Grep: (i) => ['Search in files', [i.pattern, i.path].map(text).filter(Boolean).join('  in  ')],
  WebFetch: (i) => ['Open a web page', text(i.url)],
  WebSearch: (i) => ['Search the web', text(i.query)],
  Task: (i) => ['Start a helper', text(i.prompt), text(i.description)],
  Agent: (i) => ['Start a helper', text(i.prompt), text(i.description)],
  mcp__home_base__show_page: (i) => ['Show a page', text(i.file), text(i.title)],
  mcp__home_base__team_list: () => ['Look who works on what', ''],
  ExitPlanMode: (i) => ['Carry out this plan', text(i.plan)],
}
/** Every field that is not in the words above, so that nothing is asked for out of sight. */
const SAID: Record<string, string[]> = {
  Bash: ['description', 'command'], Read: ['file_path'], Write: ['file_path', 'content'], Edit: ['file_path', 'old_string', 'new_string', 'replace_all'],
  Glob: ['pattern', 'path'], Grep: ['pattern', 'path'], WebFetch: ['url'], WebSearch: ['query'], Task: ['description', 'prompt'], Agent: ['description', 'prompt'], mcp__home_base__show_page: ['file', 'title'], ExitPlanMode: ['plan'],
}

/** The title is ours. What Claude itself says it is for is kept apart: that is no proof of anything. */
export function describe(name: string, input: Input): { title: string; detail: string; claudeSays: string } {
  const known = Object.hasOwn(WORDS, name) ? WORDS[name] : undefined
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? []
  const [title, said, claudeSays = ''] = known?.(input) ?? [server ? `${tool} (${server})` : name, '']
  const shown = Object.hasOwn(SAID, name) ? SAID[name]! : []
  const rest = Object.entries(input).filter(([field]) => !shown.includes(field))
    .map(([field, value]) => `${field}: ${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`)
  const short = (value: string) => visible(value).replace(/\s+/g, ' ').slice(0, 200)
  return { title: short(title), detail: visible([said, ...rest].filter(Boolean).join('\n')), claudeSays: short(claudeSays) }
}
/** Marks that hide or turn around text are written out: what a person agrees to must look like what it is. */
export const visible = (value: string) => value.replace(/\r\n/g, '\n')
  .replace(/[\p{Cf}\p{Co}\p{Zl}\p{Zp}]|(?![\n\t])\p{Cc}/gu, (mark) => `\\u{${mark.codePointAt(0)!.toString(16)}}`)

/** Emptiness in which something else can be out of sight, said in words. */
export const foldEmpty = (value: string) => value
  .replace(/\n(?:[^\S\n]*\n){3,}/g, (gap) => `\n[${gap.split('\n').length - 2} empty lines]\n`)
  .replace(/[^\S\n]{40,}/g, (gap) => ` [${gap.length} spaces] `)

/** Beginning and end, where it usually matters. */
export const shorten = (value: string, most: number) =>
  value.length <= most ? value : `${value.slice(0, most * 0.6)}\n… (${value.length - most} characters left out) …\n${value.slice(-most * 0.4)}`

/** What a tool gave back, as text. */
export function outcome(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => (part?.type === 'text' ? text(part.text) : `(${text(part?.type) || 'something'})`)).join('\n')
}

export function questions(input: Input): Question[] {
  return (Array.isArray(input.questions) ? input.questions : []).map((each: Input) => ({
    question: text(each?.question), header: text(each?.header), many: each?.multiSelect === true,
    options: (Array.isArray(each?.options) ? each.options : []).map((option: Input) => ({ label: text(option?.label), description: text(option?.description) })),
  }))
}
