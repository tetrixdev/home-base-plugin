import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import { until, type Browser } from './helpers.ts'

/** The chat page without a screen. */
export class ChatPage {
  browser!: Browser
  /** Chosen on the page for new conversations. */
  static mode: 'default' | 'auto' | undefined
  socket: WebSocket
  state: any = null
  messages: any[] = []
  groups: any[] = []
  items = new Map<number, any>()
  conversation: string | null = null
  closed = false
  constructor(socket: WebSocket) {
    this.socket = socket
    socket.on('close', () => { this.closed = true })
    socket.on('error', () => { this.closed = true })
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw))
      this.messages.push(message)
      if (message.type === 'state') this.state = message
      if (message.type === 'groups') this.groups = message.groups
      if (message.type === 'items') {
        if (message.all) { this.items.clear(); this.conversation = message.conversation }
        this.conversation ??= message.conversation
        for (const item of message.items) item.kind === 'gone' ? this.items.delete(item.id) : this.items.set(item.id, item)
      }
      if (message.type === 'add') {
        const item = this.items.get(message.item)
        assert.equal(item.text.length, message.at, 'no piece is missing')
        item.text += message.text
      }
    })
  }
  static async open(browser: Browser, extra: object = {}) {
    const { ticket } = (await browser.post('/api/sections/chat/ticket')).body
    const page = new ChatPage(new WebSocket(`ws://127.0.0.1:${browser.home.port}/live/chat`, ['home-base', ticket], { headers: { Origin: 'null', Host: browser.home.site.host } }))
    page.browser = browser
    await until(() => page.socket.readyState === WebSocket.OPEN)
    page.tell({ type: 'open', ...extra })
    await until(() => page.messages.some(({ type }) => type === 'items'))
    return page
  }
  tell(message: object) { this.socket.send(JSON.stringify(message)) }
  say(text: string, id = randomUUID(), conversation = this.conversation ??= randomUUID()) {
    this.tell({ type: 'say', conversation, id, text, mode: ChatPage.mode })
    return id
  }
  all(kind: string) { return [...this.items.values()].filter((item) => item.kind === kind).sort((a, b) => a.place - b.place) }
  texts(kind: string) { return this.all(kind).map(({ text }) => text) }
  sees(text: string) { return until(() => this.all('claude').some((item) => item.text.includes(text)), `"${text}" on the page`) }
  rest() { return until(() => this.state?.doing === 'idle', 'Claude is at rest') }
  open(kind = 'ask') { return until(() => this.all(kind).find(({ state }) => state === 'open'), 'a question') }
  /** Deleted: gone from every page, and kept for a while. Gives what makes it gone for good. */
  async delete() {
    const { conversation } = this
    this.act('delete')
    await until(() => this.conversation === null && this.state.conversation === null, 'deleted', 15_000)
    return () => this.tell({ type: 'forget', conversation })
  }
  act(type: string, extra: object = {}) { this.tell({ type, conversation: this.conversation, ...extra }) }
}
