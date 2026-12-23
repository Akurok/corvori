import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=ui-layout')
})

for (const streaming of [false, true]) {
  test(`opening a thinking block near the bottom keeps the trigger in place (streaming=${streaming})`, async ({
    page,
  }) => {
    if (streaming)
      await page.getByRole('button', { name: 'Stream off' }).click()
    const trigger = page.getByRole('button', { name: 'Thinking' })
    const before = (await trigger.boundingBox())!
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(
      page.getByText(streaming ? 'Reasoning line 30' : 'Reasoning line 20', {
        exact: true,
      }),
    ).toBeAttached()
    const after = (await trigger.boundingBox())!
    expect(Math.abs(after.y - before.y)).toBeLessThan(2)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })
}
