import { expect, type Locator, type Page, test } from '@playwright/test'
import type { UIMessage } from 'ai'
import sharp from 'sharp'

type Part = UIMessage['parts'][number]

function call(kind: 'exec' | 'shell', id: string, desc: string): Part {
  return {
    type: `tool-${kind}`,
    toolCallId: id,
    state: 'output-available',
    input: { desc, ...(kind === 'exec' ? { code: 'return 1' } : { cmd: 'pwd' }) },
    output: {},
  }
}

async function update(page: Page, parts: Part[] = [], finish = false) {
  await page.evaluate((json) => {
    window.dispatchEvent(
      new CustomEvent('update-fixture-work', { detail: JSON.parse(json) }),
    )
  }, JSON.stringify({ parts, finish }))
}

async function loadTranscript(page: Page) {
  await page.clock.install()
  await page.goto('/?fixture=notes&id=notes&bufferedWork')
  await expect(page.getByText('Content for buffered-prompt')).toBeVisible()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100))
}

async function openTranscript(page: Page) {
  await loadTranscript(page)
  await update(page, [call('shell', 'initial', 'Inspect the workspace')])
  const header = page.locator('[data-slot="work-block"]')
  await expect(header).toHaveAccessibleName('Expand work: Inspect the workspace')
  return header
}

async function pauseNextFade(scope: Locator) {
  await scope.evaluate((element) => {
    function pause(event: Event) {
      const { target } = event
      if (!(target instanceof HTMLElement) || !(event instanceof TransitionEvent)) return
      if (!target.matches('[data-slot="work-block"] > span.truncate')) return
      if (event.propertyName !== 'opacity') return
      target.getAnimations().find((animation) =>
        animation instanceof CSSTransition && animation.transitionProperty === 'opacity'
      )?.pause()
      element.removeEventListener('transitionrun', pause)
    }
    element.addEventListener('transitionrun', pause)
  })
}

async function expectFadeOpacity(label: Locator, progress: number, opacity: number) {
  await expect.poll(() =>
    label.evaluate((element, progress) => {
      const fade = element.getAnimations().find((animation) =>
        animation.playState === 'paused'
      )
      if (!fade?.effect) return undefined
      fade.currentTime = Number(fade.effect.getComputedTiming().duration) * progress
      return Number(getComputedStyle(element).opacity)
    }, progress)
  ).toBeCloseTo(opacity)
}

async function finishFade(label: Locator) {
  await label.evaluate((element) => {
    element.getAnimations().find((animation) => animation.playState === 'paused')
      ?.finish()
  })
}

async function letterContrast(batch: Locator, progress: number) {
  await batch.evaluate((element, progress) => {
    const fade = element.getAnimations().find((animation) =>
      animation instanceof CSSAnimation && animation.animationName === 'stream-text-fade'
    )
    if (!fade?.effect) throw new Error('Expected the new letters to be fading in')
    fade.currentTime = Number(fade.effect.getComputedTiming().duration) * progress
  }, progress)
  const { channels } = await sharp(await batch.screenshot()).stats()
  return Math.max(...channels.slice(0, 3).map(({ min, max }) => max - min))
}

test('fades in the first description and moves the highlight with the revealed letters', async ({ page }) => {
  await loadTranscript(page)
  await page.addStyleTag({
    content: '.stream-text-fade { animation-play-state: paused; }',
  })
  await pauseNextFade(page.locator('body'))
  const description = 'Refining text-reveal CSS'
  await update(page, [{
    type: 'tool-exec',
    toolCallId: 'refine',
    state: 'input-available',
    input: { desc: description },
  }])

  const header = page.getByRole('button', { name: `Expand work: ${description}` })
  const label = header.locator(':scope > span.truncate')
  await expectFadeOpacity(label, 0.5, 0.5)
  await finishFade(label)

  const letters = label.locator('[data-label] > span > span')
  await page.clock.runFor(235)
  await expect(letters).toHaveText(/^Refining\b/)
  const newest = letters.locator('.stream-text-fade').filter({ hasText: /\S/ }).last()
  await expect(newest).toHaveCSS('animation-name',
    'stream-text-fade, text-reveal-highlight')
  const startingContrast = await letterContrast(newest, 0)
  const revealedContrast = await letterContrast(newest, 0.9)
  expect(revealedContrast - startingContrast).toBeGreaterThan(20)
  const firstWidth = (await letters.boundingBox())?.width ?? 0

  await page.clock.runFor(225)
  await expect(letters).toHaveText(/^Refining text-re/)
  await expect(letters).not.toHaveText(description)
  expect((await letters.boundingBox())?.width).toBeGreaterThan(firstWidth)
  await page.clock.runFor(190)
  await expect(letters).toHaveText(description)
  await expect(letters.locator('.stream-text-fade').last()).toBeAttached()
  await page.clock.runFor(160)
  await expect(letters.locator('.stream-text-fade')).toHaveCount(0)
  await expect(letters).toHaveCSS('animation-duration', '4s')
  await expect(letters).toHaveCSS('animation-delay', '-2s')
})

test('buffers work descriptions and redirects an in-progress fade on completion', async ({ page }) => {
  const header = await openTranscript(page)
  const initialHeight = (await header.boundingBox())?.height
  await update(page, [
    call('shell', 'list', 'List files'),
    call('exec', 'changes', 'Review the changes'),
    call('shell', 'check', 'Check imports'),
  ])
  await page.clock.runFor(1499)
  await expect(header).toHaveAccessibleName('Expand work: Inspect the workspace')
  await page.clock.runFor(1)
  await expect(header).toHaveAccessibleName('Expand work: Review the changes')

  await page.clock.runFor(2000)
  await expect(header).toHaveAccessibleName('Expand work: Check imports')
  const label = header.locator(':scope > span.truncate')
  await expect(label).toHaveCSS('opacity', '1')
  await update(page, [call('shell', 'run', 'Run tests')])
  await pauseNextFade(label)
  await page.clock.runFor(1500)
  await expectFadeOpacity(label, 0.25, 0.75)
  await expect(header).toHaveAccessibleName('Expand work: Check imports')
  await update(page, [], true)
  await finishFade(label)
  await expect(header).toHaveAccessibleName('Expand work: Review the changes')
  await expect(header.getByText('Review the changes')).toHaveCSS('opacity', '1')
  await expect(label).toHaveCSS('animation-name', 'none')
  expect((await header.boundingBox())?.height).toBe(initialHeight)

  await header.evaluate((button: HTMLButtonElement) => button.click())
  await page.clock.runFor(300)
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('[data-tool-call-id="run"]')).toBeVisible()
})

test('keeps the trailing work label shimmering between tool calls', async ({ page }) => {
  const header = await openTranscript(page)
  const text = header.getByText('Inspect the workspace', { exact: true })
  await page.clock.runFor(5000)
  await expect(text).toHaveCSS('animation-name', 'text-shimmer')

  await update(page, [{ type: 'text', text: 'All checks complete.' }])
  await expect(page.getByText('All checks complete.')).toBeVisible()
  await expect(text).toHaveCSS('animation-name', 'none')
})

test('reveals the initial activity and fades into the first description', async ({ page }) => {
  await loadTranscript(page)
  await pauseNextFade(page.locator('body'))
  await update(page, [call('shell', 'initial', '')])
  const header = page.locator('[data-slot="work-block"]')
  const label = header.locator(':scope > span.truncate')
  await expect(header).toHaveAccessibleName('Expand work: Ran 1 command')
  await expectFadeOpacity(label, 0.5, 0.5)
  await page.clock.runFor(90)
  await expect(label).toHaveText('Ran')
  await finishFade(label)

  await update(page, [call('shell', 'undocumented', '')])
  await expect(header.getByText('Ran 2 commands')).toHaveCSS('opacity', '1')

  await pauseNextFade(label)
  const description = 'Inspect workspace configuration'
  await update(page, [call('exec', 'inspect', description)])
  await expectFadeOpacity(label, 0.25, 0.75)
  await page.clock.runFor(250)
  await expect(label).toHaveText('Ran 2 commands')
  await expectFadeOpacity(label, 0.25, 0.75)

  await pauseNextFade(label)
  await finishFade(label)
  await expect(header).toHaveAccessibleName(`Expand work: ${description}`)

  const reveal = header.locator('[data-label]')
  await expect(reveal).toHaveText('')
  const chevron = header.locator('svg')
  const position = await chevron.boundingBox()
  await page.clock.runFor(64)
  await expect(reveal).toHaveText(/\S/)
  const prefix = await reveal.textContent()
  expect(description.startsWith(prefix ?? '')).toBe(true)
  expect(prefix).not.toBe(description)
  await expectFadeOpacity(label, 0.75, 0.75)
  expect(await chevron.boundingBox()).toEqual(position)

  await finishFade(label)
  await update(page, [], true)
  await expect(header.getByText(description, { exact: true })).toBeVisible()
  await expect(reveal).toHaveCount(0)
})

test('keeps buffering with reduced motion and finalizes when assistant text begins', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const header = await openTranscript(page)
  await update(page, [
    call('exec', 'review', 'Review the changes'),
    call('shell', 'check', 'Check imports'),
  ])
  await page.clock.runFor(1499)
  await expect(header).toHaveAccessibleName('Expand work: Inspect the workspace')
  await page.clock.runFor(1)
  await expect(header).toHaveAccessibleName('Expand work: Review the changes')
  await expect(header.getByText('Review the changes')).toHaveCSS('opacity', '1')
  await expect(header.getByText('Review the changes')).toHaveCSS('animation-name', 'none')
  await page.clock.runFor(2000)
  await expect(header).toHaveAccessibleName('Expand work: Check imports')
  await update(page, [{ type: 'text', text: 'All checks complete.' }])
  await expect(header).toHaveAccessibleName('Expand work: Review the changes')
  await expect(page.getByText('All checks complete.')).toBeVisible()
})
