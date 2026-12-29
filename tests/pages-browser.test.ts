/** Small pages in a real browser, with a real Postgres. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import type { Page } from 'playwright-core'
import { person, setUp, shoot } from './browser-helpers.ts'
import { family } from './databases.ts'
import { start, until } from './helpers.ts'
import { pageRoutes } from '../src/pages.ts'
import type { Given, Knowledge, Where } from '../src/knowledge.ts'

const example = (name: string) => readFileSync(new URL(`../plugin/skills/knowledge/examples/${name}.html`, import.meta.url), 'utf8')
const PHONE = { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true }
const inside = (page: Page) => page.frameLocator('iframe')
const names = (page: Page) => inside(page).locator('#list b').allTextContents()

/** Someone at their phone, signed in to their own home base. */
async function at(t: TestContext, knowledge: Knowledge) {
  const home = await start(t, { routes: pageRoutes(() => knowledge) })
  const one = await person(t, PHONE)
  await setUp(one.page, home)
  const open = async (id: number, where: Where = 'shared') => { await one.page.goto('about:blank'); await one.page.goto(`${home.site.origin}/page#${where === 'shared' ? 'shared-' : ''}${id}`) }
  return { ...one, home, open }
}
const pageOf = (title: string, uses: object, text: string, shared: object | null = null): Given => ({ kind: 'page', title, text, data: { uses, shared } })
const groceries = pageOf('Groceries', { list: 'change', entry: 'change' }, example('groceries'))
const fits = async (page: Page) => assert.ok(await inside(page).locator('html').evaluate((html) => html.scrollWidth <= innerWidth), 'no sideways scrolling')

test('pages: Claude saves a list and a page, and two people tick it off, also without a connection', async (t) => {
  const { owner, anna } = await family(t)
  const { ids: [list, id] } = await owner.save('shared', [
    { kind: 'list', title: 'Groceries', source: 'groceries', parts: [{ kind: 'entry', title: 'milk', data: { amount: 2, unit: 'l' } }, { kind: 'entry', title: 'bread' }] }, groceries], 'claude')
  const [me, her] = await Promise.all([at(t, owner), at(t, anna)])
  await Promise.all([me.open(id!), her.open(id!)])
  await inside(me.page).getByText('2 l').waitFor()
  await inside(her.page).getByText('bread').waitFor()
  await me.page.getByText('From you. Never type a password').or(me.page.getByText('From Owner. Never type a password')).waitFor()
  const tick = (page: Page, name: string) => inside(page).getByRole('checkbox', { name })
  await tick(me.page, 'milk').tap()
  await until(async () => (await owner.items('shared', { part_of: list, kind: 'entry' }, null))[0]!.data.done === true)
  // She sees it without doing anything, and what is done stays where it is.
  await until(async () => await tick(her.page, 'milk').getAttribute('aria-checked') === 'true', 'the other phone shows it', 8000)
  assert.deepEqual(await names(her.page), ['milk', 'bread'])

  // In the shop, without a connection.
  await me.context.setOffline(true)
  await tick(me.page, 'bread').tap()
  await inside(me.page).getByLabel('What to add').fill('6 eggs')
  await inside(me.page).getByRole('button', { name: 'Add' }).tap()
  await until(async () => await tick(me.page, 'bread').getAttribute('aria-checked') === 'true' && (await names(me.page)).length === 3, 'shown at once')
  await me.page.getByText('2 not sent yet').waitFor()
  await shoot(me.page, 'groceries-offline')
  // Meanwhile she adds something too.
  await inside(her.page).getByLabel('What to add').fill('cheese')
  await inside(her.page).getByRole('button', { name: 'Add' }).tap()
  await until(async () => (await owner.items('shared', { kind: 'entry' }, null)).length === 3)
  await me.context.setOffline(false)
  await until(async () => (await names(me.page)).length === 4 && (await names(her.page)).length === 4, 'both have all four', 10_000)
  const all = await owner.items('shared', { kind: 'entry' }, null)
  assert.deepEqual(all.map(({ title, data }) => [title, data]).sort(), [['bread', { done: true }], ['cheese', {}], ['eggs', { amount: 6 }], ['milk', { done: true, amount: 2, unit: 'l' }]])
  assert.equal(await me.page.locator('#state').textContent(), '')

  await fits(me.page)
  for (const height of [640, 300]) {
    await me.page.setViewportSize({ width: 360, height })
    const box = (await inside(me.page).getByRole('button', { name: 'Add' }).boundingBox())!
    assert.ok(box.y + box.height <= height, `the button to add is in sight at ${height}`)
  }
  await me.page.setViewportSize(PHONE.viewport)
  await shoot(me.page, 'groceries')
  await inside(me.page).getByText('Remove the 2 that are done').tap()
  await until(async () => (await owner.items('shared', { kind: 'entry' }, null)).length === 2)
  assert.deepEqual([...me.problems, ...her.problems], [])
})

test('pages: a list that is not there yet begins with the first thing on it', async (t) => {
  const { owner } = await family(t)
  const { ids: [id] } = await owner.save('shared', [groceries], 'claude')
  const { page, open } = await at(t, owner)
  await open(id!)
  await inside(page).getByText('Nothing on the list.').waitFor()
  await inside(page).getByLabel('What to add').fill('1,5 kg potatoes')
  await inside(page).getByRole('button', { name: 'Add' }).tap()
  await inside(page).getByText('1.5 kg').waitFor()
  const [found] = await until(async () => { const all = await owner.find('shared', ['potatoes'], { kind: 'list' }); return all.length ? all : null })
  assert.deepEqual([found.title, found.parts[0].data], ['Groceries', { amount: 1.5, unit: 'kg' }])
})

test('pages: a recipe puts its ingredients on the list, and one undo takes them back', async (t) => {
  const { owner, anna } = await family(t)
  const lasagne = (title: string): Given => ({ kind: 'recipe', title, text: 'Bake it for\n40 minutes.', data: { servings: 4, minutes: 60 }, parts: [{ kind: 'ingredient', title: 'milk', data: { amount: 0.5, unit: 'l' } }, { kind: 'ingredient', title: 'salt' }] })
  const { ids: [shared] } = await owner.save('shared', [lasagne('Lasagne')], 'claude')
  await owner.save('own', [lasagne('Secret soup')], 'claude')
  const { ids: [id] } = await owner.save('own', [pageOf('Recipes', { recipe: 'change', ingredient: 'change' }, example('recipes'), { recipe: 'change', ingredient: 'change', list: 'change', entry: 'change' })], 'claude')
  const { page, open, problems } = await at(t, owner)
  await open(id!, 'own')
  await inside(page).getByText('only for me').waitFor()
  await shoot(page, 'recipes')
  await inside(page).getByRole('button', { name: 'Lasagne' }).tap()
  await inside(page).getByText('0.5 l milk').waitFor()
  await inside(page).getByRole('button', { name: 'More servings' }).tap()
  await inside(page).getByText('0.63 l milk').waitFor()
  await fits(page)
  await shoot(page, 'recipe')
  await inside(page).getByRole('button', { name: 'Put on the grocery list' }).tap()
  await inside(page).getByText('2 added.').waitFor()
  await until(async () => (await owner.items('shared', { kind: 'entry' }, null)).length === 2)
  const [milk] = await anna.find('shared', ['milk'], { kind: 'entry' })
  assert.deepEqual([milk.data, milk.links], [{ for: 'Lasagne', amount: 0.63, unit: 'l' }, [{ id: shared, kind: 'recipe', title: 'Lasagne', word: 'for', to: true }]])
  await inside(page).getByRole('button', { name: 'All recipes' }).tap()
  await inside(page).getByRole('button', { name: 'Secret soup' }).tap()
  await inside(page).getByText('4 servings', { exact: true }).waitFor()
  await inside(page).getByRole('button', { name: 'Put on the grocery list' }).tap()
  await until(async () => (await owner.items('shared', { kind: 'entry' }, null)).length === 4)
  // Of a recipe that is only mine, the family sees its name on the list and nothing else.
  assert.deepEqual((await anna.find('shared', ['soup'])).map(({ kind, links }) => [kind, links ?? null]), [['entry', null], ['entry', null]])
  const [last] = await owner.history('shared')
  assert.match(last.through, /^page \d+ "Recipes", by Owner$/)
  await owner.undo('shared', last.action, '')
  assert.equal((await owner.items('shared', { kind: 'entry' }, null)).length, 2)
  assert.deepEqual(problems, [])
})

test('pages: one from the family reaches nothing that is mine, and text in an item never runs', async (t) => {
  const { owner, anna } = await family(t)
  const { ids: [secret] } = await owner.save('own', [{ kind: 'note', title: 'my secret' }], '')
  const bad = '<img src=x onerror="document.title=\'ran\';home.save({kind:\'note\',title:\'ran\'})"><script>document.title="ran"</script><a href="https://example.org/x">x</a>'
  await owner.save('shared', [{ kind: 'note', title: 'Hello', text: bad }, { kind: 'person', title: 'Not named' }], '')
  const hers = `<title>Hers</title><p id="out"></p><div id="notes"></div><button type="button">Go</button><script>
    const tried = async (what) => { try { return JSON.stringify(await what()) } catch (error) { return error.message } }
    const attempts = async () => [
      await tried(() => home.items({ kind: 'note', where: 'own' })), await tried(() => home.items({ id: ${secret}, where: 'own' })), await tried(() => home.save({ kind: 'note', title: 'x' }, { where: 'own' })),
      await tried(() => home.items({ kind: 'person' })), await tried(() => home.items({ kind: 'page' })),
      await tried(() => localStorage.getItem('key')), await tried(() => document.cookie), await tried(() => parent.document.title), await tried(() => fetch('/api/me')),
    ]
    home.follow(async () => { notes.innerHTML = (await home.items({ kind: 'note' })).map(({ text }) => text).join('') })
    tried(() => home.save({ kind: 'note', title: 'without a press' })).then((said) => { out.textContent = said })
    document.querySelector('button').addEventListener('click', async () => { out.textContent = (await attempts()).join('\\n') + '\\nend' })
  </script>`
  const { ids: [id] } = await anna.save('shared', [pageOf('Hers', { note: 'change' }, hers)], '')
  const { page, open, home } = await at(t, owner)
  const asked: string[] = []
  page.on('request', (request) => { if (!request.url().startsWith(home.site.origin)) asked.push(request.url()) })
  await open(id!)
  await page.getByText('From Anna. Never type a password or key here.').waitFor()
  await inside(page).getByText('only change something right after a press').waitFor()
  await inside(page).locator('#notes img').waitFor({ state: 'attached' })
  await inside(page).getByRole('button', { name: 'Go' }).tap()
  await inside(page).getByText('end').waitFor()
  const said = (await inside(page).locator('#out').textContent())!
  assert.ok(!said.includes('secret'), said)
  assert.equal(said.match(/does not use what is only yours/g)?.length, 2, said)
  assert.match(said, /\n\[\]\n\[\]\n/)
  await until(async () => await page.getByText('Not saved').count() || (await owner.items('own', {}, null)).length === 1)
  assert.deepEqual((await owner.items('own', {}, null)).map(({ title }) => title), ['my secret'])
  assert.equal(await inside(page).locator('html').evaluate(() => document.title), 'Hers')
  assert.deepEqual((await owner.items('shared', { kind: 'note' }, null)).map(({ title }) => title), ['Hello'])
  assert.deepEqual(asked, [])
  // The same, asked of the server directly.
  const { ids: [plain] } = await owner.save('own', [{ kind: 'note', title: 'no page' }], '')
  const post = (path: string, body: object) => page.evaluate(async ([path, body]) => (await fetch(`/api/pages/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Home-Base-Key': localStorage.getItem('key')! }, body: JSON.stringify(body) })).json(), [path, body] as const)
  assert.match((await post('items', { page: { where: 'own', id: plain }, ask: {} })).error, /not here any more/)
  assert.match((await post('save', { page: { where: 'shared', id }, items: [{ id, text: 'x' }] })).error, /no item/)
  assert.match((await post('save', { page: { where: 'shared', id }, items: [{ kind: 'page', title: 'x' }] })).error, /may not change a page/)
  // Changed by someone else: it says so, once.
  await anna.save('shared', [{ id: id!, title: 'Hers 2' }], '')
  await page.getByText('changed since you last opened it').waitFor({ timeout: 8000 })
})

test('pages: without a sign-in there is nothing to see', async (t) => {
  const { owner } = await family(t)
  const { ids: [id] } = await owner.save('shared', [groceries], '')
  const { home } = await at(t, owner)
  const { page } = await person(t, PHONE)
  await page.goto(`${home.site.origin}/page#shared-${id}`)
  await page.getByRole('heading', { name: 'Please sign in' }).waitFor()
  assert.equal((await page.request.get(`${home.site.origin}/api/pages`)).status(), 401)
})
