import { expect, test } from '@playwright/test'

const workHeader = '[data-slot="work-block"]'
const detail = '[data-work-id] [data-slot="virtualized-row-transition"]'

test('shows web search titles and fully visible source websites', async ({ page }) => {
  const title = 'A new result about prime gaps '.repeat(5).trim()
  const url = 'https://math.scientificamerican.test/articles/prime-gaps'
  let loads = 0
  await page.setViewportSize({ width: 420, height: 760 })
  await page.route('**/fixture-search-output.json', (route) => {
    loads++
    return route.fulfill({
      json: JSON.stringify({
        results: [
          { title, url },
          { title: 'Recent developments', url: 'https://science.test/results' },
        ],
      }),
    })
  })

  await page.goto('/?fixture=notes&id=notes&builtinWork')
  await page.locator(workHeader).click()
  const search = page.getByRole('button', { name: 'Searched the web', exact: true })
  const results = page.getByRole('list', { name: 'Search results' })
  await expect(search).toHaveAttribute('aria-expanded', 'false')
  await expect(results).toHaveCount(0)
  expect(loads).toBe(0)
  await search.click()

  await expect(results.getByRole('listitem')).toHaveCount(2)
  expect(loads).toBe(1)
  const firstResult = results.getByRole('link').first()
  await expect(firstResult).toHaveAttribute('href', url)
  const titleLabel = firstResult.getByTitle(title)
  expect(
    await titleLabel.evaluate((node) =>
      node.clientWidth > 0 && node.scrollWidth > node.clientWidth
    ),
  ).toBe(true)

  const hosts = await results.getByRole('link').evaluateAll((links) =>
    links.map((link) => {
      const source = link.lastElementChild!
      return {
        host: source.textContent,
        fits: source.scrollWidth === source.clientWidth,
        right: source.getBoundingClientRect().right,
      }
    })
  )
  expect(hosts.map(({ host }) => host)).toEqual([
    'math.scientificamerican.test',
    'science.test',
  ])
  expect(hosts.every(({ fits }) => fits)).toBe(true)
  expect(hosts[0].right).toBe(hosts[1].right)
})

test('shows exec descriptions and shimmer while preserving fallbacks and exact source', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&builtinWork')
  const header = page.locator(workHeader)
  await expect(header.getByText('Check the results', { exact: true })).toBeVisible()
  await expect(header).toHaveAccessibleName('Expand work: Check the results')
  await header.click()

  await expect(page.getByText('Waiting for 12s', { exact: true })).toBeVisible()
  await expect(page.getByText('Waited for 3s', { exact: true })).toBeVisible()
  await expect(page.getByText('Killed shell #7', { exact: true })).toBeVisible()
  await expect(page.getByText('Listed tools', { exact: true })).toBeVisible()

  const filename = 'published-report-'.repeat(20) + '.md'
  const attachment = page.locator('[data-tool-call-id="attach"]')
  await expect(attachment).toContainText('Attached')
  const filenameLabel = attachment.getByTitle(filename)
  expect(await filenameLabel.evaluate((label) =>
    label.scrollWidth > label.clientWidth
    && getComputedStyle(label).textOverflow === 'ellipsis'
  )).toBe(true)

  const skill = page.getByRole('button', { name: 'Read rewrite', exact: true })
  await expect(page.getByText('Revise prose')).toHaveCount(0)
  await skill.click()
  await expect(page.getByText('Revise prose')).toBeVisible()

  const running = page.getByRole('button', { name: 'Check the results', exact: true })
  await expect(running.locator('.text-shimmer')).toHaveText('Check the results')
  const fallback = page.getByRole('button', { name: 'Executing tools', exact: true })
  await expect(fallback.locator('.text-shimmer')).toHaveText('Executing tools')
  await expect(page.getByRole('button', { name: 'Executed tools', exact: true }))
    .toBeVisible()

  const exec = page.getByRole('button', { name: 'Inspect the file', exact: true })
  await expect(exec.locator('.text-shimmer')).toHaveCount(0)
  const source = page.locator('[data-tool-call-id="script"] pre code')
  await expect(source).toHaveCount(0)
  await exec.click()
  await expect(source).toBeVisible()
  expect(await source.textContent()).toBe(
    '  // Inspect the file\r\n\r\nreturn 42;  \r\n',
  )
})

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
  expect(result.mounted).toBeLessThan(24)
  expect(Math.abs(result.top - result.finalTop)).toBeLessThanOrEqual(1)
  const diff = page.locator('[data-tool-call-id="mixed-edit-0-0"]')
  const shell = page.locator('[data-tool-call-id="mixed-shell-0-0"]')
  const read = page.locator('[data-tool-call-id="mixed-read"]')
  const todo = page.locator('[data-tool-call-id="mixed-todo-0"]')
  const reasoning = page.locator('[data-slot="reasoning-block"]').first()
  await expect(diff.getByRole('button')).toBeVisible()
  await expect(shell.getByRole('button')).toBeVisible()
  const headers = await Promise.all(
    [read, todo, diff, reasoning, shell].map(async (block) => {
      const trigger = block.locator('[data-block-trigger]')
      await expect(trigger).toBeVisible()
      return trigger.evaluate((button) => {
        const icon = button.querySelector('svg')!
        const label = icon.nextElementSibling!
        return {
          iconX: icon.getBoundingClientRect().x,
          height: button.getBoundingClientRect().height,
          colors: [icon, label, ...label.querySelectorAll('span')].map(
            (element) => getComputedStyle(element).color,
          ),
        }
      })
    }),
  )
  const iconPositions = headers.map(({ iconX }) => iconX)
  expect(Math.max(...iconPositions) - Math.min(...iconPositions)).toBeLessThan(1)
  expect(new Set(headers.map(({ height }) => height)).size).toBe(1)
  expect(new Set(headers.flatMap(({ colors }) => colors)).size).toBe(1)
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
    page.evaluate(() => document.documentElement.scrollHeight - innerHeight - scrollY)
  ).toBeGreaterThan(30)
  await expect(header).toBeInViewport({ ratio: 1 })

  const { initialTop, finalTop, mounted, openSpacing, spacing, faded } = await header
    .evaluate(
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

test('windows consecutive file reads and seeks directly to an offscreen row', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&largeWork=2000&longToolList')
  const header = page.locator(workHeader)
  await expect(header).toHaveAccessibleName('Expand work: Read 2000 files')
  await header.click()
  const reads = page.locator('[data-slot="read-file-block"]')
  await expect.poll(() => reads.count()).toBeLessThan(100)
  await expect(page.getByText('large-work-1998.ts', { exact: true }))
    .toHaveCount(0)
  await page.getByRole('button', { name: 'Seek last work detail' }).click()
  await expect(page.getByText('large-work-1998.ts', { exact: true }))
    .toBeInViewport()
  await expect.poll(() => reads.count()).toBeLessThan(100)
})

test('consecutive file rows reveal progressively and wait for the reveal to finish', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/?fixture=notes&id=notes&largeWork=2000&longToolList')
  const header = page.locator(workHeader)
  await header.scrollIntoViewIfNeeded()
  await page.mouse.move(550, 250)
  await page.mouse.wheel(0, -120)
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.scrollHeight - innerHeight - scrollY)
  ).toBeGreaterThan(30)

  const selector = `${detail}[data-state="opening"]`
  const opening = page.locator(selector)
  const { early, later, stillOpening } = await header.evaluate(
    async (button, selector) => {
      ;(button as HTMLButtonElement).click()
      let panels: Element[]
      do {
        await new Promise(requestAnimationFrame)
        panels = Array.from(document.querySelectorAll(selector))
      } while (!panels.length)
      const panel = panels[0]!
      const animations = panels.flatMap((item) => item.getAnimations())
      for (const animation of animations) animation.pause()
      await Promise.all(animations.map((animation) => animation.ready))

      const sampleReveal = async (fraction: number) => {
        for (const animation of animations) {
          animation.currentTime = Number(animation.effect!.getTiming().duration)
            * fraction
        }
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        const content = panel.firstElementChild!.firstElementChild!
        const { top, bottom } = content.getBoundingClientRect()
        const clip = getComputedStyle(content).clipPath.match(/-?[\d.]+px/g)
        const clippedTop = Number.parseFloat(clip?.[0] ?? '0')
        const clippedBottom = Number.parseFloat(clip?.[2] ?? clip?.[0] ?? '0')
        return Math.min(innerHeight, bottom - clippedBottom) - (top + clippedTop)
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

  expect(early).toBeGreaterThan(0)
  expect(later).toBeGreaterThan(early)
  expect(stillOpening).toBe(true)
  await page.getByRole('button', { name: 'Append work detail' }).click()
  await expect(header).toHaveAccessibleName('Collapse work: Read 2001 files')
  await expect(opening.first()).toBeAttached()
  await opening.evaluateAll((panels) => {
    for (const panel of panels) {
      for (const animation of panel.getAnimations()) animation.finish()
    }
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
