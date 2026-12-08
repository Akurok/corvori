import { expect, test } from '@playwright/test'

const workHeader = '[data-slot="work-block"]'
const detail = '[data-work-id] [data-slot="virtualized-row-transition"]'

test('reveals mixed work with paths and commands before mounting their output', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/?fixture=notes&id=notes&mixedWork&serializedWork')
  const header = page.locator(workHeader)
  await header.scrollIntoViewIfNeeded()
  await page.mouse.move(550, 250)
  await page.mouse.wheel(0, -120)
  await expect(header).toBeInViewport({ ratio: 1 })

  const result = await header.evaluate(async (button, selector) => {
    const top = button.getBoundingClientRect().top
    const deadline = performance.now() + 5000
    let faded = false
    let mounted = 0
    ;(button as HTMLButtonElement).click()
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame)
      const first = document.querySelector(`${selector}[data-state]`)
      if (first) {
        mounted = Math.max(mounted, document.querySelectorAll(selector).length)
        const opacity = Number(getComputedStyle(first).opacity)
        faded ||= opacity > 0.02 && opacity < 0.98
      } else if (mounted) {
        return {
          top,
          finalTop: button.getBoundingClientRect().top,
          faded,
          mounted,
        }
      }
    }
    throw new Error('Mixed work did not settle')
  }, detail)

  expect(result.faded).toBe(true)
  expect(result.mounted).toBeLessThan(16)
  expect(Math.abs(result.top - result.finalTop)).toBeLessThanOrEqual(1)
  const diff = page.locator('[data-tool-call-id="mixed-edit-0-0"]')
  const shell = page.locator('[data-tool-call-id="mixed-shell-0-0"]')
  await expect(diff.getByRole('button')).toBeVisible()
  await expect(shell.getByRole('button')).toBeVisible()
  await expect(diff.locator('[data-slot="code-container"]')).toHaveCount(0)
  await expect(shell.locator('[data-slot="terminal-text"]')).toHaveCount(0)
  await diff.locator('[data-block-trigger]').click()
  await expect(diff.locator('[data-slot="code-container"]')).toBeVisible()
})

test('reveals only viewport work and keeps the header anchored through handoff', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/?fixture=notes&id=notes&largeWork=2000')
  const header = page.locator(workHeader)
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await header.scrollIntoViewIfNeeded()
  await page.mouse.move(550, 250)
  await page.mouse.wheel(0, -120)
  await expect.poll(() =>
    page.evaluate(() =>
      document.documentElement.scrollHeight - innerHeight - scrollY
    )
  ).toBeGreaterThan(30)
  await expect(header).toBeInViewport({ ratio: 1 })

  const { initialTop, finalTop, mounted, openSpacing, spacing, faded } =
    await header.evaluate(
      async (button, selector) => {
        const readSpacing = (rows: NodeListOf<Element>) => {
          const tops = Array.from(rows).slice(0, 2).map((row) =>
            row.firstElementChild!.firstElementChild!.getBoundingClientRect()
              .top
          )
          return tops[1]! - tops[0]!
        }
        const initialTop = button.getBoundingClientRect().top
        const spacing: number[] = []
        const deadline = performance.now() + 5000
        let mounted = 0
        let faded = false
        ;(button as HTMLButtonElement).click()
        while (performance.now() < deadline) {
          await new Promise(requestAnimationFrame)
          const rows = document.querySelectorAll(selector)
          const opening = document.querySelectorAll(`${selector}[data-state]`)
          mounted = Math.max(mounted, opening.length)
          if (opening.length >= 2) spacing.push(readSpacing(opening))
          if (opening[0]) {
            const opacity = Number(getComputedStyle(opening[0]).opacity)
            faded ||= opacity > 0.02 && opacity < 0.98
          }
          if (mounted && !opening.length) {
            return {
              initialTop,
              finalTop: button.getBoundingClientRect().top,
              mounted,
              openSpacing: readSpacing(rows),
              spacing,
              faded,
            }
          }
        }
        throw new Error('Work did not settle')
      },
      detail,
    )

  expect(mounted).toBeGreaterThan(0)
  expect(mounted).toBeLessThan(30)
  expect(faded).toBe(true)
  expect(Math.abs(finalTop - initialTop)).toBeLessThanOrEqual(1)
  expect(spacing.length).toBeGreaterThan(0)
  expect(Math.max(...spacing.map((gap) => Math.abs(gap - openSpacing))))
    .toBeLessThanOrEqual(1)
  await expect(page.getByText('large-work-0.ts', { exact: true })).toBeVisible()
  await expect(page.getByText('large-work-1998.ts', { exact: true }))
    .toHaveCount(0)
  await page.getByRole('button', { name: 'Seek last work detail' }).click()
  await expect(page.getByText('large-work-1998.ts', { exact: true }))
    .toBeVisible()
})

test('preserves the tail while registering work above it', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/?fixture=notes&id=notes&largeWork=200&tail')
  const header = page.locator(workHeader)
  await expect(header).toBeInViewport()
  const { distances, tailVisibleAtHandoff } = await header.evaluate(
    async (button, selector) => {
      const distances: number[] = []
      const deadline = performance.now() + 5000
      const root = button.closest('[data-slot="transcript-window"]')!
      let tailVisibleAtHandoff: boolean | undefined
      let active = false
      const observer = new MutationObserver(() => {
        if (root.querySelector(`${selector}[data-state]`)) {
          active = true
        } else if (active && tailVisibleAtHandoff === undefined) {
          // Check the handoff commit before the next browser scroll event.
          const tail = root.querySelector(
            '[data-tool-call-id="large-work-198"]',
          )
          tailVisibleAtHandoff = false
          if (!tail) return
          const { bottom, top } = tail.getBoundingClientRect()
          tailVisibleAtHandoff = bottom > 0 && top < innerHeight
            && getComputedStyle(tail).visibility === 'visible'
        }
      })
      observer.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-state'],
      })
      ;(button as HTMLButtonElement).click()
      try {
        while (performance.now() < deadline) {
          await new Promise(requestAnimationFrame)
          if (!active) continue
          const distance = document.documentElement.scrollHeight - innerHeight
            - scrollY
          distances.push(distance)
          if (tailVisibleAtHandoff !== undefined) {
            return { distances, tailVisibleAtHandoff }
          }
        }
        throw new Error('Work did not settle')
      } finally {
        observer.disconnect()
      }
    },
    detail,
  )

  expect(tailVisibleAtHandoff).toBe(true)
  expect(distances.length).toBeGreaterThan(1)
  expect(distances.every((distance) => Math.abs(distance) <= 1)).toBe(true)
  await expect(page.getByText('large-work-198.ts', { exact: true }))
    .toBeVisible()
})

test('a second click cancels work before the staged rows mount', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&largeWork=200')
  const header = page.locator(workHeader)
  await expect(header).toBeInViewport()
  await header.evaluate(async (element) => {
    const button = element as HTMLButtonElement
    button.click()
    await new Promise<void>((done) => {
      requestAnimationFrame(() => {
        button.click()
        done()
      })
    })
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator(detail)).toHaveCount(0)
})

test('windows a long tool list and seeks directly to an offscreen item', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&largeWork=2000&longToolList')
  await page.locator(workHeader).click()
  const list = page.locator('[data-slot="read-file-block"]')
  await expect(list.getByText('2000 files')).toBeVisible()
  await expect.poll(() => list.getByRole('listitem').count()).toBeLessThan(100)
  await expect(page.getByText('large-work-1998.ts', { exact: true }))
    .toHaveCount(0)
  await page.getByRole('button', { name: 'Seek last work detail' }).click()
  await expect(page.getByText('large-work-1998.ts', { exact: true }))
    .toBeInViewport()
  await expect.poll(() => list.getByRole('listitem').count()).toBeLessThan(100)
})

test('a tall tool list reveals progressively and waits for the reveal to finish', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/?fixture=notes&id=notes&largeWork=2000&longToolList')
  const header = page.locator(workHeader)
  await header.scrollIntoViewIfNeeded()
  await page.mouse.move(550, 250)
  await page.mouse.wheel(0, -120)
  await expect.poll(() =>
    page.evaluate(() =>
      document.documentElement.scrollHeight - innerHeight - scrollY
    )
  ).toBeGreaterThan(30)

  const selector = `${detail}[data-state="opening"]`
  const opening = page.locator(selector)
  const { early, later, stillOpening } = await header.evaluate(
    async (button, selector) => {
      ;(button as HTMLButtonElement).click()
      let panel: Element | null
      do {
        await new Promise(requestAnimationFrame)
        panel = document.querySelector(selector)
      } while (!panel)
      const animations = panel.getAnimations()
      for (const animation of animations) animation.pause()
      await Promise.all(animations.map((animation) => animation.ready))

      const sampleReveal = async (fraction: number) => {
        for (const animation of animations) {
          animation.currentTime = Number(animation.effect!.getTiming().duration)
            * fraction
        }
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        const content = panel!.firstElementChild!.firstElementChild!
        const { top, bottom } = content.getBoundingClientRect()
        const clip = getComputedStyle(content).clipPath.match(/-?[\d.]+px/g)
        const clippedBottom = Number.parseFloat(clip?.[2] ?? clip?.[0] ?? '0')
        return Math.min(innerHeight, bottom - clippedBottom) - top
      }

      const early = await sampleReveal(0.2)
      const later = await sampleReveal(0.5)
      const duration = Number(animations[0]?.effect?.getTiming().duration ?? 0)
      const deadline = performance.now() + duration * 2
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame)
      }
      return {
        early,
        later,
        stillOpening: panel.getAttribute('data-state') === 'opening',
      }
    },
    selector,
  )

  expect(early).toBeGreaterThan(10)
  expect(later).toBeGreaterThan(early + 10)
  expect(stillOpening).toBe(true)
  const list = page.locator('[data-slot="read-file-block"]')
  await page.getByRole('button', { name: 'Append work detail' }).click()
  await expect(list.getByText('2001 files')).toBeVisible()
  await expect(opening).toHaveCount(1)
  await opening.evaluate((panel) => {
    for (const animation of panel.getAnimations()) animation.finish()
  })
  await expect(opening).toHaveCount(0)
})

test('opens all work immediately for reduced motion and can reach the last detail', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/?fixture=notes&id=notes&largeWork=200&tail')
  const header = page.locator(workHeader)
  await header.click()
  await expect(page.locator(`${detail}[data-state]`)).toHaveCount(0)
  await page.getByRole('button', { name: 'Seek last work detail' }).click()
  await expect(page.getByText('large-work-198.ts', { exact: true }))
    .toBeVisible()
})
