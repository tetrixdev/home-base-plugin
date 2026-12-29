/** The page Keys on a phone. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { person, press, setUp, shoot } from './browser-helpers.ts'
import { start } from './helpers.ts'

test('enter a key, change it, delete it, on a phone', async (t) => {
  const home = await start(t)
  const { page, problems } = await person(t, { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true })
  const fits = async (button: string, height = 640) => {
    await page.setViewportSize({ width: 360, height })
    const place = page.getByRole('button', { name: button, exact: true })
    await place.scrollIntoViewIfNeeded()
    const box = (await place.boundingBox())!
    assert.ok(box.height >= 44 && box.y + box.height <= height, `${button} can be pressed`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no scrolling sideways')
    await page.setViewportSize({ width: 360, height: 640 })
  }
  await setUp(page, home)
  await press(page, 'Devices and signing out')
  await press(page, 'Keys')
  await page.getByText('No keys yet').waitFor()
  await press(page, 'Add a key')
  assert.equal(await page.getByLabel('Name', { exact: false }).first().inputValue(), 'hetzner')
  const value = `made-up-${'x1y2z3'.repeat(6)}`
  await page.getByLabel('Key', { exact: true }).fill(value)
  assert.equal(await page.getByLabel('Key', { exact: true }).evaluate((field) => getComputedStyle(field).getPropertyValue('-webkit-text-security')), 'disc')
  await page.getByLabel('What you use it for').fill('my servers')
  await shoot(page, 'keys-form')
  await fits('Save')
  await fits('Save', 300)
  await press(page, 'Save')
  await page.getByText('Only reads at api.hetzner.cloud.').waitFor()
  await shoot(page, 'keys-confirm')
  await fits('Confirm', 300)
  await press(page, 'Confirm')
  await page.getByText('Not used yet.').waitFor()
  await shoot(page, 'keys-list')
  await fits('Add a key')
  assert.ok(home.secrets.hider.finds(value))
  assert.ok(!(await page.content()).includes(value))

  await press(page, 'Change hetzner')
  assert.equal(await page.getByLabel('New key').inputValue(), '')
  await page.getByLabel('Commands may have it').check()
  await press(page, 'Save the change')
  await press(page, 'Confirm')
  await page.getByText('Commands get it, as HCLOUD_TOKEN.').waitFor()
  assert.ok(home.secrets.hider.finds(value), 'the key itself stayed')

  // Another key, and no words about it: then it says nothing there, and not the key.
  const other = `made-up-${'a7b8c9'.repeat(6)}`
  await press(page, 'Change hetzner')
  await page.getByLabel('New key').fill(other)
  await page.getByLabel('What you use it for').fill('')
  await press(page, 'Save the change')
  await press(page, 'Confirm')
  // Only in the list: what the key is for also stands where it is confirmed.
  await page.getByRole('button', { name: 'Add a key' }).waitFor()
  assert.ok(home.secrets.hider.finds(other))
  await page.locator('#page').getByText('Commands get it, as HCLOUD_TOKEN.').waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(other))
  assert.equal(home.secrets.find('hetzner')!.about, '')

  await press(page, 'Add a key')
  await page.getByRole('combobox').selectOption('Something else')
  await press(page, 'Save')
  await press(page, 'Confirm')
  await page.getByText('Say where this key may be used').waitFor()
  await press(page, 'Cancel')
  await press(page, 'Back')

  await press(page, 'Change hetzner')
  await press(page, 'Delete')
  await press(page, 'Confirm and delete')
  await page.getByText('No keys yet').waitFor()
  assert.deepEqual(home.secrets.list(), [])
  assert.deepEqual(problems, [])
})
