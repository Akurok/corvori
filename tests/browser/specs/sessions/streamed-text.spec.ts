import { expect, type Page, test } from '@playwright/test'

const fixture = '/?fixture=notes&id=notes&backgrounds'
const opening = '**The ferry was halfway across the channel**'
const ending = ' when [Mara](https://example.com) saw `him`.'

function append(page: Page, text: string, done = false) {
  return page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('stream-fixture-text', { detail }))
  }, { text, done })
}

test('fades only fresh chat prose and finishes rendering Markdown after the last batch', async ({ page }) => {
  await page.clock.install()
  await page.goto(fixture)
  const reply = page.locator('[data-message-id="work"] [data-slot="text-block"]')
  await expect(reply).toContainText('Regression checks passed.')
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  await append(page, opening)
  await expect(reply.locator('.streaming-cursor-root')).toHaveCount(1)
  await page.clock.runFor(180)
  const bold = reply.locator('strong')
  const partial = await bold.innerText()
  expect(partial).toMatch(/^The /)
  expect(partial).not.toContain('channel')
  await expect(bold.locator('span').filter({ hasText: /\S/ }).first()).toBeVisible()
  await expect(reply.locator('p').first().locator('span')).toHaveCount(0)

  await append(page, ending, true)
  await page.clock.fastForward(2000)
  await page.clock.fastForward(300)
  await expect(bold).toHaveText(opening.slice(2, -2))
  await expect(reply.getByRole('link', { name: 'Mara' })).toBeVisible()
  await expect(reply.locator('code')).toHaveText('him')
  await expect(reply.locator('.streaming-cursor, strong span')).toHaveCount(0)
})

test('renders live chat text immediately with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(fixture)
  const reply = page.locator('[data-message-id="work"] [data-slot="text-block"]')
  await expect(reply).toContainText('Regression checks passed.')
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  await append(page, opening)
  await expect(reply.locator('strong')).toHaveText(opening.slice(2, -2))
  await expect(reply.locator('strong .stream-text-fade')).toHaveCount(0)
})
