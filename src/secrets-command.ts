/** `secrets`, for a Claude that home base started: see bin/secrets. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const USAGE = `secrets list                                        which keys there are, and what for
secrets request --with <key> GET https://...        a web request; home base adds the key
    [--data '<text>' | --data @file | --data -]     what to send along
    [--header 'Name: value']                        may be given more than once
secrets run --with <key> -- <command>               a command that gets the key in a variable
secrets ask <name> --for '<what you need it for>'   asks the person for a key that is not there yet`
const say = (words: string) => console.error(words)
const { HOME_BASE_KEYS: door, HOME_BASE_KEYS_CODE: code } = process.env

async function ask(path: string, body: object = {}): Promise<Response> {
  const answer = await fetch(`${door}/${path}`, { method: 'POST', headers: { authorization: `Bearer ${code}` }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('Home base does not answer.') })
  if (!answer.ok) throw new Error((await answer.json().catch(() => ({}))).error ?? 'That did not work.')
  return answer
}
async function main([what, ...args]: string[]): Promise<number> {
  if (!what || what === 'help' || what === '--help') { console.log(USAGE); return 0 }
  if (!door || !code) throw new Error('This only works in a Claude that home base started.')
  if (what === 'list') {
    const { keys } = await (await ask('list')).json()
    if (!keys.length) console.log('There are no keys yet.')
    for (const { name, about, to, writes, runs, variable } of keys)
      console.log(`${name}${about ? `: ${about}` : ''}${to.length ? `\n  request: ${to.join(', ')}, ${writes ? 'reading and changing' : 'only reading'}` : ''}${runs ? `\n  run: in $${variable}` : ''}`)
    return 0
  }
  const end = args.indexOf('--')
  const { values, positionals } = parseArgs({ args: end < 0 ? args : args.slice(0, end), allowPositionals: true, options: { with: { type: 'string', multiple: true }, data: { type: 'string' }, header: { type: 'string', multiple: true }, for: { type: 'string' } } })
  const names = values.with ?? []
  // With one word it is a line for the shell, as after `sh -c`.
  const command = end < 0 ? positionals : args.slice(end + 1)
  if (what === 'run' && names.length && command.length) {
    const { env } = await (await ask('run', { names, what: command.join(' ') })).json()
    const line = command.length === 1 ? command[0]! : command.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(' ')
    // In our place, so that signals and what comes in reach the command.
    const around = join(import.meta.dirname, '../bin/around')
    process.execve!(around, [around, line], { ...process.env, ...env } as Record<string, string>)
  }
  if (what === 'ask' && positionals.length === 1) {
    console.log((await (await ask('ask', { name: positionals[0], about: values.for })).json()).words)
    return 0
  }
  const { data, header = [] } = values
  const [method, url] = positionals.length === 1 ? [data === undefined ? 'GET' : 'POST', positionals[0]] : positionals
  if (what === 'request' && names.length === 1 && method && url) {
    const body = data === undefined ? undefined : data === '-' ? readFileSync(0) : data.startsWith('@') ? readFileSync(data.slice(1)) : Buffer.from(data)
    const headers: Record<string, string> = body && isJson(body) ? { 'content-type': 'application/json' } : {}
    for (const each of header) headers[each.slice(0, each.indexOf(':')).trim().toLowerCase()] = each.slice(each.indexOf(':') + 1).trim()
    const answer = await ask('request', { name: names[0], method, url, headers, body: body?.toString('base64') })
    const { status, words, to } = JSON.parse(Buffer.from(answer.headers.get('x-about')!, 'base64url').toString())
    process.stdout.write(Buffer.from(await answer.arrayBuffer()))
    if (status >= 200 && status < 300) return 0
    say(`\nThe answer was ${status} ${words}${to ? `, to ${to}. Home base does not follow that by itself` : ''}.`)
    return 1
  }
  say(USAGE)
  return 64
}
function isJson(body: Buffer): boolean {
  try { JSON.parse(body.toString()); return true } catch { return false }
}
main(process.argv.slice(2)).then((status) => { process.exitCode = status }, (error) => { say(error.message); process.exitCode = 1 })
