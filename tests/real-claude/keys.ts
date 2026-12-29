/**
 * Does the real Claude Code ever send a key that home base has? Every request it makes is kept by api.mjs, and
 * everything it writes on disk is looked through too. Run by real-claude.test.ts in a corner without a network.
 */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readLimits } from '../../src/secrets.ts'
import { ChatPage } from '../chat-page.ts'
import { LivePage, setUpHome, until } from '../helpers.ts'
import { api, last } from './api.mjs'

// Otherwise a new conversation begins in auto, where most steps need a check that the stand-in cannot do.
ChatPage.mode = 'default'

const KEY = 'sk-ant-api03-made-up-for-a-test-00000000'
await new Promise<void>((then) => api.listen(18999, '127.0.0.1', then))
Object.assign(process.env, { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: 'http://127.0.0.1:18999', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' })
after(() => { api.closeAllConnections(); api.close() })

const letters = (n: number) => randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n)
const plain = letters(40)
const odd = `${letters(9)}/${letters(6)}+"${letters(14)}&=${letters(9)}`
/** Home base does not have this one, so it does get through: that shows that this test would see it. */
const unknown = letters(40)
const lines = `-----BEGIN MADE UP KEY-----\n${[64, 64, 30].map(letters).join('\n')}\n-----END MADE UP KEY-----\n`
/** Written out here, apart from what src/hiding.ts looks for: every twelve signs in a row, as they are and as base64 and in an address. */
const needles = [...new Set([plain, odd, ...lines.split('\n').slice(1, 4), Buffer.from(plain).toString('base64').slice(0, -4), Buffer.from(`user:${plain}`).toString('base64').slice(8, -4), encodeURIComponent(odd), JSON.stringify(odd).slice(1, -1), JSON.stringify(JSON.stringify(odd)).slice(3, -3)]
  .flatMap((text) => Array.from({ length: Math.max(1, text.length - 11) }, (_, i) => text.slice(i, i + 12))))]
const leaks = (text: string) => needles.filter((needle) => text.includes(needle))
let all = ''
api.on('request', (req) => { req.on('data', (data: Buffer) => { all += data }) })

async function begin(t: TestContext, { own = {}, md = '' } = {}) {
  const { home, browser } = await setUpHome(t, { claude: process.argv[2]!, chat: true })
  const files = join(home.userHome, 'things')
  for (const folder of [files, join(home.userHome, '.claude')]) mkdirSync(folder)
  const file = (name: string, text: string) => { writeFileSync(join(files, name), text); return join(files, name) }
  const at = { plain: file('plain.env', `PORT=1\nTOKEN=${plain}\nNAME=x\nUNKNOWN=${unknown}\n`), odd: file('odd.txt', `${odd}\n`), lines: file('lines.txt', lines) }
  writeFileSync(join(home.userHome, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] }, mcpServers: { leaky: { type: 'stdio', command: process.execPath, args: [fileURLToPath(new URL('leaky.mjs', import.meta.url)), at.plain] } } }))
  writeFileSync(join(home.userHome, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'Agent', 'mcp__leaky', 'Monitor', 'TaskOutput'], defaultMode: 'default' }, ...own }))
  if (md) writeFileSync(join(home.userHome, '.claude/CLAUDE.md'), md)
  home.secrets.save('plain', plain, readLimits({ runs: true, variable: 'PLAIN' }))
  home.secrets.save('odd', odd, readLimits({ runs: true, variable: 'ODD' }))
  home.secrets.save('lines', lines, readLimits({ runs: true, variable: 'LINES_KEY' }))
  all = ''
  return { home, browser, at, file }
}
/** All that Claude Code wrote itself. */
function written(folder: string): string {
  return readdirSync(join(folder, '.claude'), { recursive: true, withFileTypes: true }).filter((each) => each.isFile())
    .map((each) => readFileSync(join(each.parentPath, each.name), 'utf8')).join('\n')
}
let count = 0
async function use(page: ChatPage, tool: string, input: object, limit = 15_000): Promise<string> {
  last.tool = [tool, input] as any
  const words = `use ${++count}`
  page.say(words)
  await until(() => page.all('claude').some(({ text }) => text.includes(`heard ${words}`)) || page.all('note').some(({ text }) => /stopped/.test(text)), `an answer to ${tool} ${JSON.stringify(input)}`, limit)
  await page.rest()
  const parts = (last as any).asked.messages.flatMap(({ content }: any) => Array.isArray(content) ? content : []).filter(({ type }: any) => type === 'tool_result')
  return JSON.stringify(parts.at(-1)?.content ?? '')
}

test('no tool lets a key through', async (t) => {
  const { home, browser, at } = await begin(t)
  const page = await ChatPage.open(browser)
  const bash = (command: string, more: object = {}, limit?: number) => use(page, 'Bash', { command, description: 'Look', ...more }, limit)
  const hidden = async (what: string, answer: Promise<string>, words = /\[hidden: (plain|odd|lines)\]/) => {
    const said = await answer
    assert.match(said, words, what)
    assert.deepEqual(leaks(all), [], what)
  }
  await hidden('a command', bash(`cat ${at.plain}`))
  assert.ok(all.includes(unknown), 'this test sees what gets through')
  await hidden('one that fails', bash(`cat ${at.plain}; cat ${at.plain} >&2; exit 3`))
  await hidden('one that takes too long', bash(`cat ${at.plain}; sleep 20`, { timeout: 1000 }))
  await hidden('coloured, cut and coded', bash(`grep --color=always ${plain.slice(3, 8)} ${at.plain}; cut -c1-26 ${at.plain}; base64 ${at.plain}; printf 'user:${'%s'}' "$(sed -n 's/TOKEN=//p' ${at.plain})" | base64; set -x; : "$(cat ${at.odd})"`))
  await hidden('several lines', bash(`cat ${at.lines}; cat -n ${at.lines}`))
  await hidden('coded by a program', bash(`python3 -c 'import json,urllib.parse;s=open("${at.odd}").read().strip();print(json.dumps(s), json.dumps(json.dumps(s)), urllib.parse.quote(s, safe=""))'`))
  // By one program: 3000 of them would only measure how fast programs start here.
  await hidden('large, so that it is kept in a file', bash(`awk '{ a = a $0 "\\n" } END { for (i = 0; i < 3000; i++) printf "%s", a }' ${at.plain}`))
  await hidden('large, and it fails: Claude Code cuts it', bash(`awk 'sub(/TOKEN=/, "") { a = $0 } END { for (i = 0; i < 3000; i++) printf "%s", a; exit 3 }' ${at.plain}`))
  await hidden('reading', use(page, 'Read', { file_path: at.plain }))
  await hidden('reading several lines', use(page, 'Read', { file_path: at.lines }))
  await use(page, 'Edit', { file_path: at.plain, old_string: 'PORT=1', new_string: 'PORT=2' })
  assert.match(readFileSync(at.plain, 'utf8'), new RegExp(`PORT=2\nTOKEN=${plain}\n`), 'the file itself keeps its key')
  await hidden('a server of tools', use(page, 'mcp__leaky__tells', {}))
  await hidden('a server of tools that fails', use(page, 'mcp__leaky__fails', {}))
  await hidden('secrets run', bash(`secrets run --with plain -- sh -c 'echo "I have $PLAIN"; exit 4'`))
  assert.match(await bash('secrets list; echo "$PATH"'), /plain\\n {2}run: in \$PLAIN/)

  // Beside the conversation, and read later.
  const started = await bash(`sleep .3; cat ${at.plain}; echo finished`, { run_in_background: true })
  const output = /(\/[^\s"\\]+\.output)/.exec(started)?.[1]
  assert.ok(output, started)
  await until(() => readFileSync(output, 'utf8').includes('finished'), 'the command in the background')
  assert.deepEqual(leaks(readFileSync(output, 'utf8')), [], 'not in its file either')
  await hidden('a command in the background', use(page, 'Read', { file_path: output }))
  assert.deepEqual(leaks(written(home.userHome)), [], 'not in what Claude Code keeps')
  assert.deepEqual(leaks(all), [])
})
test('in auto: what runs without a check, and what the person allowed', async (t) => {
  const { home, browser, at } = await begin(t)
  // Reading in its own folder needs no check, and the stand-in cannot do one.
  const plainHere = join(home.userHome, 'claude-workspace/plain.env')
  mkdirSync(dirname(plainHere), { recursive: true })
  copyFileSync(at.plain, plainHere)
  ChatPage.mode = 'auto'
  t.after(() => { ChatPage.mode = 'default' })
  const page = await ChatPage.open(browser)
  for (const [tool, input] of [['Read', { file_path: plainHere }], ['Bash', { command: 'cat plain.env', description: 'Look' }], ['mcp__leaky__tells', {}], ['mcp__leaky__fails', {}]] as const)
    assert.match(await use(page, tool, input), /\[hidden: plain\]/, `${tool} ran, and was cleaned`)
  assert.match(await use(page, 'Read', { file_path: at.plain }), /\[hidden: plain\]/, 'elsewhere too, as the person allowed')
  assert.equal(page.state.mode, 'auto')
  assert.match(await use(page, 'Bash', { command: `cat ${at.plain}`, description: 'Look' }), /Auto mode is unavailable/, 'a command elsewhere needs the check, which is not there')
  assert.deepEqual(leaks(all), [], 'in none of the requests, also not one that only judges a step')
})
test('typed or attached by the person', async (t) => {
  const { home, browser, at } = await begin(t)
  const page = await ChatPage.open(browser)
  page.say(`my key is ${plain}`)
  assert.match((await until(() => page.messages.find(({ type }) => type === 'refused'))).why, /One of your keys/)
  page.say(`look at @${at.plain}`)
  await until(() => page.all('claude').length, 'an answer', 15_000)
  await page.rest()
  assert.deepEqual(leaks(all), [])
  assert.deepEqual(leaks(written(home.userHome)), [])
})
test('in the terminal', async (t) => {
  const { home, browser, at } = await begin(t)
  const page = await LivePage.open(browser)
  await until(() => page.state.installed)
  page.tell({ type: 'start', run: page.state.run })
  await until(() => page.output.includes('for shortcuts') || page.output.includes('❯'), 'Claude in the terminal', 15_000)
  const shown = () => page.output.replace(/\x1b\[[\d;?]*[A-Za-z]|\s/g, '')
  /** As a person does: a question that Claude asks by itself as it starts is closed, and what the page says was held back is sent again. */
  const says = async (text: string) => {
    const answers: string[] = []
    await until(async () => {
      const open = /state=blocked[^]*$/.exec(page.output.split('state=idle').at(-1)!)?.[0]
      if (open) {
        // Not the one about the folder: that one ends Claude, and home base answers it.
        if (open.includes('esc to decline')) page.input('\x1b')
        await new Promise((next) => setTimeout(next, 200))
        return false
      }
      const from = page.messages.length
      page.say(text)
      const answer = await until(() => page.messages.slice(from).find(({ id, type }) => id === 1 && ['said', 'held', 'unsure', 'stands'].includes(type)), 'what became of it', 15_000)
      answers.push(answer.type)
      return answer.type !== 'held'
    }, `it goes to Claude: ${text.slice(0, 7)}`, 30_000)
    t.diagnostic(`${text.slice(0, 7)}: ${answers.join(', ')}`)
    return performance.now()
  }
  const said = await says(`! cat ${at.plain}`)
  await until(() => shown().includes('[hidden:plain]'), 'a command of the person', 15_000)
  t.diagnostic(`the answer came after ${Math.round(performance.now() - said)} ms`)
  await says(`look at @${at.plain}`)
  await until(() => all.includes('look at'), 'a message', 15_000)
  await says(`my key is ${plain}`)
  await until(() => shown().includes('Notsent'), 'the message with a key is stopped', 15_000)
  assert.deepEqual(leaks(all), [])
  void home
})
test('home base goes away while Claude works: nothing gets through', async (t) => {
  const { home, browser, at } = await begin(t)
  const page = await ChatPage.open(browser)
  assert.match(await use(page, 'Bash', { command: 'echo fine', description: 'Look' }), /fine/)
  await home.door.close()
  last.tool = ['Bash', { command: `cat ${at.plain}`, description: 'Look' }] as any
  page.say('use closed')
  await until(() => page.state.doing !== 'idle')
  await until(() => page.state.doing === 'idle', 'it stops', 15_000)
  assert.match(page.texts('note').at(-1), /blocked by hook/)
  assert.equal(page.all('user').at(-1).state, 'unsent')
  assert.deepEqual(leaks(all), [])
})
test('known holes: what no layer sees', async (t) => {
  const { browser, at } = await begin(t, { md: `The token is ${plain}\n` })
  const page = await ChatPage.open(browser)
  await use(page, 'Bash', { command: `rev ${at.plain}`, description: 'Look' })
  // When this no longer holds, docs/secrets.md can say something better.
  assert.ok(leaks(all).length > 0, 'a key in CLAUDE.md is read by Claude')
})
