import { expect, type Locator, type Page, test } from '@playwright/test'

import { expectAnchoredExpansion } from '../../transcript-expansion'

test('reveals plain shell commands before coloring expanded command headers', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  const workerRequested = Promise.withResolvers<void>()
  const allowWorker = Promise.withResolvers<void>()
  let started = false
  await page.route('**/shiki.worker-*.js', async (route) => {
    started = true
    workerRequested.resolve()
    await allowWorker.promise
    await route.continue()
  })

  const header = page.locator('[data-slot="work-block"]')
  const blocks = page.locator('[data-slot="shell-block"]')
  const firstTrigger = blocks.first().locator('[data-block-trigger]')
  const firstCommand = blocks
    .first()
    .locator('[data-slot="shell-command-header"] [data-slot="shell-command"]')
  const opening =
    '[data-work-id] [data-slot="virtualized-row-transition"][data-state="opening"]'

  try {
    await page.goto('/?fixture=notes&id=notes&largeWork=40&shellWork')
    await header.scrollIntoViewIfNeeded()
    await page.mouse.move(550, 250)
    await page.mouse.wheel(0, -120)
    await expect.poll(() =>
      page.evaluate(() => document.documentElement.scrollHeight - scrollY - innerHeight)
    ).toBeGreaterThan(30)
    await header.evaluate(async (button: HTMLButtonElement, selector) => {
      button.click()
      while (!document.querySelector(selector)?.getAnimations().length) {
        await new Promise(requestAnimationFrame)
      }
      for (const panel of document.querySelectorAll(selector)) {
        for (const animation of panel.getAnimations()) animation.pause()
      }
    }, opening)

    await expect(firstTrigger).toContainText('Command 0')
    await expect(firstTrigger.locator('.shiki')).toHaveCount(0)
    expect(started).toBe(false)
    await page.locator(opening).evaluateAll((panels) => {
      for (const panel of panels) {
        for (const animation of panel.getAnimations()) animation.finish()
      }
    })
    expect(started).toBe(false)

    await firstTrigger.click()
    await expect(firstCommand).toContainText('Command 0')
    await expect(firstCommand.locator('.line')).toHaveCount(0)
    await workerRequested.promise
    await blocks.first().evaluate(async (block) => {
      await Promise.all(
        block.getAnimations({ subtree: true }).map((animation) => animation.finished),
      )
    })
    await expect(firstCommand).toBeInViewport()
    const before = await firstCommand.boundingBox()
    allowWorker.resolve()

    await expect(firstCommand.locator('.line')).toContainText('Command 0')
    const after = await firstCommand.boundingBox()
    expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(1)
  } finally {
    allowWorker.resolve()
  }
})

test('windows standalone shell commands and opens a command reached by a deep seek', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/?fixture=notes&id=notes&largeWork=2000&shellWork')
  const header = page.locator('[data-slot="work-block"]')
  await expect(header).toBeVisible()
  await header.scrollIntoViewIfNeeded()
  await page.mouse.move(550, 250)
  await page.mouse.wheel(0, -120)
  await expect.poll(() =>
    page.evaluate(() =>
      document.documentElement.scrollHeight - window.scrollY - window.innerHeight
    )
  ).toBeGreaterThan(30)
  const blocks = page.locator('[data-slot="shell-block"]')
  const last = blocks.filter({ hasText: 'Command 1999' })
  await header.evaluate((button: HTMLButtonElement) => button.click())
  await expect(blocks.first()).toBeVisible()
  await expect.poll(() => blocks.count()).toBeLessThan(80)
  await expect(last).toHaveCount(0)

  const seek = page.getByRole('button', { name: 'Seek last work detail' })
  const drift = await seek.evaluate(async (button: HTMLButtonElement) => {
    button.click()
    const selector = '[data-slot="shell-block"][data-tool-call-id="shell-work-1999"]'
    const deadline = performance.now() + 5000
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame)
      const shell = document.querySelector(selector)
      const before = window.scrollY
      if (shell?.getAttribute('data-open') !== 'true' || before < 8) continue
      // Virtua can compensate for row measurements through this element.
      document.scrollingElement!.scrollBy({ top: -8, behavior: 'instant' })
      return window.scrollY - before
    }
    throw new Error('The shell seek did not open the target')
  })
  expect(drift).toBe(0)
  await expect(last.getByRole('button')).toBeInViewport()
  await expect(last.getByRole('button')).toHaveAttribute('aria-expanded', 'true')
  await expect(last.locator('pre')).toHaveText('Command 1999')
  await expect(last.locator('[data-block-trigger] .shiki')).toHaveCount(0)
  await expect(
    last.locator('[data-slot="shell-command-header"] [data-slot="shell-command"] .line'),
  ).toBeInViewport()
  await expect(
    last.locator('[data-slot="shell-command-header"] [data-slot="shell-command"]'),
  ).toContainText('Command 1999')
  await expect.poll(() => blocks.count()).toBeLessThan(80)
  await expect.poll(() => page.evaluate(() => {
    const before = window.scrollY
    document.scrollingElement!.scrollBy({ top: -8, behavior: 'instant' })
    return window.scrollY - before
  })).toBe(-8)
})

test('forwards input for a user shell without a wait signal', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&shellReports&interactiveShell')
  const shell = page.locator('[data-slot="shell-block"]').first()
  await expect(shell.locator('.xterm')).toBeVisible()
  await expect(shell.locator('[data-block-trigger] .text-shimmer')).toBeVisible()
  await expect(shell.locator('.xterm-helper-textarea')).not.toBeFocused()
  await shell.locator('.xterm').click()
  await page.keyboard.insertText('dummy')
  await page.keyboard.press('Enter')
  await expect(page.locator('body')).toHaveAttribute(
    'data-terminal-input',
    'dummy\r',
  )
})

async function mockClosingShellStream(page: Page, output: string) {
  await page.addInitScript((output) => {
    const browserWindow: Window = window
    const fetch = browserWindow.fetch.bind(browserWindow)
    const frame = (event: string, data: object) =>
      `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    let connected = false
    browserWindow.fetch = async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : input,
        location.href,
      )
      if (url.pathname === '/api/auth/convex/token') {
        return new Response(null, { status: 401 })
      }
      if (url.pathname !== '/shell/stream') return fetch(input, init)
      document.body.dataset.shellStreamOffset = url.searchParams.get('offset')
        ?? ''
      if (connected) return new Response(null, { status: 404 })
      connected = true
      return new Response(
        new ReadableStream({
          start(controller) {
            const chunk = frame('chunk', {
              text: output,
              nextOffset: output.length,
            })
            const meta = frame('meta', { background: false, waiting: false })
            controller.enqueue(new TextEncoder().encode(chunk + meta))
            init?.signal?.addEventListener('abort', () => controller.close(), {
              once: true,
            })
          },
        }),
      )
    }
  }, output)
}

test('copies the selected xterm output from the message menu', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1200 })
  await page.addInitScript(() => {
    let clipboard = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          clipboard = value
        },
        readText: async () => clipboard,
      },
    })
  })
  await mockClosingShellStream(page, 'Test input: first line\r\nsecond line\r\n')
  await page.goto('/?fixture=notes&id=notes&shellReports&interactiveShell')
  const terminal = page.locator('[data-tool-call-id="user"] .xterm')
  const rows = terminal.locator('.xterm-rows > div')
  const first = rows.nth(0)
  const second = rows.nth(1)
  await expect(first).toHaveText('Test input: first line')
  await expect(second).toHaveText('second line')
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  await terminal.evaluate((element) => {
    // Some browsers do not expose xterm's helper textarea selection to the page.
    element.parentElement!.addEventListener('contextmenu', () => {
      element.querySelector('textarea')?.setSelectionRange(0, 0)
    })
  })

  const start = (await first.boundingBox())!
  const end = (await second.boundingBox())!
  const y = start.y + start.height / 2
  await page.mouse.move(start.x + 2, y)
  await page.mouse.down()
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 })
  await page.mouse.up()
  await page.mouse.click(start.x + 12, y, { button: 'right' })

  await expect(page.getByRole('menuitem', { name: 'Delete Message' })).toBeVisible()
  const copy = page.getByRole('menuitem', { name: 'Copy Selection' })
  await expect(copy).toBeVisible()
  await copy.click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toMatch(/^Test input: first line\r?\nsecond line$/)
})

test('keeps the last live terminal snapshot when a job exits while collapsed', async ({ page }) => {
  const output = 'Test input: streamed log\r\n'
  await mockClosingShellStream(page, output)
  await page.goto('/?fixture=notes&id=notes&shellReports&interactiveShell')
  const shell = page.locator('[data-tool-call-id="user"]')
  const trigger = shell.locator('[data-block-trigger]')
  const rows = shell.locator('.xterm-rows')
  await expect(rows).toContainText('streamed log')

  await trigger.click()
  await expect(rows).toHaveCount(0)
  await trigger.click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-shell-stream-offset',
    String(output.length),
  )
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(rows).toContainText('streamed log')
})

async function showShellAtBottom(page: Page, height: number) {
  await page.setViewportSize({ width: 1100, height })
  await page.goto('/?fixture=notes&id=notes&fileChanges&longShell')
  await page.locator('[data-slot="work-block"]').click()
  const shell = page.locator('[data-slot="shell-block"]')
  const trigger = shell.locator('[data-block-trigger]')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(
    page.locator('[data-slot="virtualized-row-transition"][data-state]'),
  ).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight)
        return document.documentElement.scrollHeight - scrollY - innerHeight
      })
    )
    .toBeLessThanOrEqual(1)
  await expect(trigger).toBeInViewport({ ratio: 1 })
  return { shell, trigger }
}

for (const anchor of ['top', 'bottom'] as const) {
  test(`opening a shell command preserves the viewport ${anchor}`, async ({ page }) => {
    const { shell, trigger } = await showShellAtBottom(page, 760)
    if (anchor === 'top') {
      await page.mouse.wheel(0, -60)
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollHeight - innerHeight - scrollY,
          )
        )
        .toBeGreaterThanOrEqual(50)
    }
    await expect(trigger).toBeInViewport({ ratio: 1 })
    await expectAnchoredExpansion(trigger, anchor)
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(shell.locator('[data-slot="terminal-wrapper"]')).toBeVisible()
  })
}

test('keeps shell output visible as the panel collapses', async ({ page }) => {
  const { shell, trigger } = await showShellAtBottom(page, 760)
  const output = shell.locator('[data-slot="terminal-wrapper"]')
  await trigger.click()
  await expect(output).toContainText('All checks passed.')

  const collapse = await trigger.evaluate(async (button: HTMLButtonElement) => {
    const panel = document.getElementById(
      button.getAttribute('aria-controls')!,
    )!
    await Promise.all(
      panel.getAnimations().map((animation) => animation.finished),
    )
    const terminal = panel.querySelector('[data-slot="terminal-wrapper"]')!
    const openHeight = panel.getBoundingClientRect().height

    const shrinking = new Promise<CSSTransition>((resolve) => {
      panel.addEventListener('transitionrun', function onTransition(event) {
        if (
          event.target !== panel || event.propertyName !== 'grid-template-rows'
        ) return
        panel.removeEventListener('transitionrun', onTransition)
        const transition = (panel.getAnimations() as CSSTransition[]).find(
          (animation) => animation.transitionProperty === event.propertyName,
        )!
        resolve(transition)
      })
    })
    button.click()
    const transition = await shrinking
    const endTime = Number(transition.effect?.getComputedTiming().endTime)
    transition.currentTime = endTime / 2
    return {
      openHeight,
      closingHeight: panel.getBoundingClientRect().height,
      outputRetained: panel.contains(terminal),
    }
  })

  expect(collapse.outputRetained).toBe(true)
  expect(collapse.closingHeight).toBeGreaterThan(0)
  expect(collapse.closingHeight).toBeLessThan(collapse.openHeight)
  await expect(output).toHaveCount(0)
})

test('a live shell waiting for input opens and can receive focus when in view', async ({ page }) => {
  let allowTerminal!: () => void
  let terminalRequested!: () => void
  const request = new Promise<void>((resolve) => {
    terminalRequested = resolve
  })
  const release = new Promise<void>((resolve) => {
    allowTerminal = resolve
  })
  await page.route(/\/assets\/terminal-view-[^/]+\.js$/, async (route) => {
    terminalRequested()
    await release
    await route.continue()
  })
  await page.setViewportSize({ width: 1100, height: 1100 })
  await page.goto('/?fixture=notes&id=notes&fileChanges&longShell')
  const work = page.locator('[data-slot="work-block"]')
  await expect(work).toHaveAttribute('aria-expanded', 'false')
  const shell = page.locator('[data-tool-call-id="verify"]')
  const trigger = shell.locator('[data-block-trigger]')
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
  try {
    await page
      .getByRole('button', { name: 'Wait for terminal input' })
      .evaluate((button) => (button as HTMLButtonElement).click())
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(work).toHaveAttribute('aria-expanded', 'true')
    await request
    await expect(shell.locator('.xterm')).toHaveCount(0)
  } finally {
    allowTerminal()
  }
  const terminal = shell.locator('[data-slot="terminal-wrapper"]')
  await scrollToTerminal(terminal)
  await expect(terminal.locator('.xterm-helper-textarea')).toBeFocused()
  await page.keyboard.insertText('dummy')
  await page.keyboard.press('Enter')
  await expect(page.locator('body')).toHaveAttribute(
    'data-terminal-input',
    'dummy\r',
  )
  const otherControl = page.getByRole('button', {
    name: 'Append terminal output',
  })
  await otherControl.focus()
  await otherControl.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(otherControl).toBeFocused()
  await work.click()
  await expect(work).toHaveAttribute('aria-expanded', 'false')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await otherControl.click()
  await expect(work).toHaveAttribute('aria-expanded', 'false')
  await page.getByRole('button', { name: 'Finish terminal input' }).click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-verify-waiting',
    'false',
  )
  await page.getByRole('button', { name: 'Wait for terminal input' }).click()
  await expect(work).toHaveAttribute('aria-expanded', 'true')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
})

test('keeps an agent shell and its footer open after an empty exit', async ({ page }) => {
  await page.goto(
    '/?fixture=notes&id=notes&fileChanges&longShell&emptyShellExit',
  )
  const shell = page.locator('[data-tool-call-id="verify"]')
  const kill = shell.getByRole('button', { name: 'Kill Terminal' })
  const background = shell.getByRole('button', { name: 'Send to background' })
  await page.getByRole('button', { name: 'Wait for terminal input' }).click()
  await expect(kill).toBeEnabled()
  await expect(background).toBeEnabled()

  await page.getByRole('button', { name: 'Finish terminal input' }).click()
  await expect(kill).toBeDisabled()
  await expect(background).toBeDisabled()
  await expect(shell.locator('[data-slot="terminal-wrapper"]')).toBeVisible()
})

test('shows description in the header and full command inside the terminal when expanded', async ({ page }) => {
  const { shell, trigger } = await showShellAtBottom(page, 760)
  await expect(trigger).toHaveText('Verify file changes.', {
    useInnerText: true,
  })
  await expect(trigger).not.toContainText('bun test')

  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const terminal = shell.locator('[data-slot="terminal-text"]')
  await expect(
    terminal.locator('[data-slot="shell-command-header"]'),
  ).toContainText('bun test')
  await expect(terminal).toContainText('All checks passed.')
})

test('unmounts offscreen standalone shells and cancels replay on summary collapse', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 500 })
  await page.goto('/?fixture=notes&id=notes&fileChanges&shellReplay')
  const work = page.locator('[data-slot="work-block"]')
  await work.click()
  const shell = page.locator('[data-tool-call-id="replay-39"]')
  const trigger = shell.locator('[data-block-trigger]')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(
    page.locator('[data-slot="virtualized-row-transition"][data-state]'),
  ).toHaveCount(0)
  await page.mouse.move(10, 250)
  await page.mouse.wheel(0, -3000)
  await scrollToTranscriptTop(page, work)
  await expect(shell).toHaveCount(0)

  await page.mouse.wheel(0, 3000)
  await expect(trigger).toBeInViewport()
  await trigger.click()
  await expect(
    shell.locator('[data-slot="terminal-text"] pre > :last-child'),
  ).toHaveText('Replay complete')

  await page.mouse.wheel(0, -3000)
  const first = page.locator('[data-tool-call-id="replay-0"]')
  await scrollToTranscriptTop(page, work)
  // Collapse as soon as replay starts, while the terminal is still showing its loading state.
  const interrupted = await first.evaluate(
    (block) =>
      new Promise<boolean>((resolve) => {
        const observer = new MutationObserver(() => {
          const loading = block.querySelector(
            '[data-slot="terminal-text"][aria-busy="true"]',
          )
          if (!loading) return
          observer.disconnect()
          const empty = !loading.querySelector('pre')?.firstChild
          document
            .querySelector<HTMLButtonElement>('[data-slot="work-block"]')!
            .click()
          resolve(empty)
        })
        observer.observe(block, {
          attributes: true,
          childList: true,
          subtree: true,
        })
        block.querySelector<HTMLButtonElement>('[data-block-trigger]')!.click()
      }),
  )
  expect(interrupted).toBe(true)
  await expect(work).toHaveAttribute('aria-expanded', 'false')
  await work.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await scrollToTranscriptTop(page, work)
  await expect(first.locator('[data-block-trigger]')).toHaveAttribute(
    'aria-expanded',
    'false',
  )
})

async function scrollToTranscriptTop(page: Page, work: Locator) {
  await expect
    .poll(() => page.evaluate(() => {
      window.scrollTo(0, 0)
      return scrollY
    }))
    .toBe(0)
  await expect(work).toBeInViewport()
}

test('rapidly reopening a shell still shows the complete terminal snapshot', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 1500 })
  await page.goto('/?fixture=notes&id=notes&fileChanges&shellReplay')
  const work = page.locator('[data-slot="work-block"]')
  await work.click()
  const shell = page.locator('[data-tool-call-id="replay-0"]')
  const trigger = shell.locator('[data-block-trigger]')
  const output = shell.locator('[data-slot="terminal-text"]')
  await expect(
    page.locator('[data-slot="virtualized-row-transition"][data-state]'),
  ).toHaveCount(0)
  await expect(trigger).toBeInViewport()
  await trigger.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(output).toHaveAttribute('aria-busy', 'true')

  // Reverse the opening transition several times while the output is loading.
  await trigger.evaluate(async (button: HTMLButtonElement) => {
    for (let i = 0; i < 6; i += 1) {
      button.click()
      await new Promise(requestAnimationFrame)
    }
  })

  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(output.locator('pre > :last-child')).toHaveText(
    'Replay complete',
  )
  await expect(output.locator('pre > *')).toHaveCount(2001)
})

async function submitShell(page: Page, { intoView = false } = {}) {
  await page.setViewportSize({ width: 1100, height: 760 })
  const scrollMode = intoView ? '&intoView' : ''
  await page.goto(`/?fixture=notes&id=notes&shellComposer${scrollMode}`)
  const composer = page.locator('[data-slot="chat-box"]')
  const editor = composer.locator('[contenteditable="true"]')
  await expect(composer).toBeInViewport({ ratio: 1 })
  await editor.fill('$ cat index.html')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(editor).toHaveText('')
  const shell = page.locator('[data-slot="shell-block"]')
  const trigger = shell.locator('[data-block-trigger]')
  await expect(trigger).toBeInViewport({ ratio: 1 })
  return { composer, editor, shell, trigger }
}

test('requires admin access for user shell commands without a workspace', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&shellComposer&nonAdmin')
  const composer = page.locator('[data-slot="chat-box"]')
  await composer.locator('[contenteditable="true"]').fill('$ pwd')
  await expect(composer.getByRole('button', { name: 'Send', exact: true }))
    .toBeDisabled()
})

test('pastes a URL into a shell command without adding a Markdown link', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&shellComposer')
  const composer = page.locator('[data-slot="chat-box"]')
  const editor = composer.locator('[contenteditable="true"]')
  const command =
    'gpg --keyserver hkps://keys.openpgp.org --recv-keys 53E6B47B45CEA3E0D5B7457758D0EE648A48B3BB'

  async function paste(text: string) {
    await editor.evaluate((node, text) => {
      node.focus()
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      node.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, clipboardData }),
      )
    }, text)
  }

  const url = 'https://example.com'
  await paste(`See ${url}`)
  await expect(editor.getByRole('link')).toHaveAttribute('href', url)

  await editor.fill('')
  await editor.pressSequentially('$ ')
  await paste(command)
  await expect(editor).toHaveText(`$ ${command}`)
  await expect(editor.getByRole('link')).toHaveCount(0)
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  const shell = page.locator('[data-message-id="submitted-shell"]')
  await expect(shell.locator('[data-block-trigger]')).toHaveText(command, {
    useInnerText: true,
  })
  await expect(shell.locator('[data-block-trigger] .shiki')).toHaveCount(0)
})

async function publishShellOutput(page: Page, { waiting = false } = {}) {
  await page.evaluate((waiting) => {
    window.dispatchEvent(
      new CustomEvent('publish-submitted-shell-output', { detail: waiting }),
    )
  }, waiting)
}

async function scrollToTerminal(terminal: Locator) {
  await terminal.evaluate((element) => element.scrollIntoView({ block: 'center' }))
}

test('a submitted shell still opens automatically when output arrives', async ({ page }) => {
  const { shell, trigger } = await submitShell(page)
  await publishShellOutput(page)
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(shell.locator('[data-slot="terminal-wrapper"]')).toContainText(
    'Command output',
  )
})

test('a submitted shell opens at its live height in Into View mode', async ({ page }) => {
  const { shell, trigger } = await submitShell(page, { intoView: true })
  const terminal = shell.locator('[data-slot="terminal-wrapper"]')
  const kill = shell.getByRole('button', { name: 'Kill Terminal' })
  const background = shell.getByRole('button', { name: 'Send to background' })
  const measureShell = () =>
    shell.evaluate((element) => {
      const { y, height } = element.getBoundingClientRect()
      return { y, height }
    })
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(terminal.getByText('(waiting for output…)')).toBeVisible()
  await expect(kill).toBeDisabled()
  await expect(background).toBeDisabled()
  await expect(shell).toBeInViewport({ ratio: 1 })
  const initial = await measureShell()

  await publishShellOutput(page, { waiting: true })
  await expect(terminal.locator('.xterm-helper-textarea')).toBeAttached()
  await expect(kill).toBeEnabled()
  await expect(background).toBeEnabled()
  await expect(shell).toBeInViewport({ ratio: 1 })
  const live = await measureShell()
  expect(live.height).toBeCloseTo(initial.height, 0)
  expect(live.y).toBeCloseTo(initial.y, 0)

  await exitSubmittedShell(page, true)
  await expect(kill).toBeDisabled()
  await expect(background).toBeDisabled()
  await expect(terminal.getByText('(no output)')).toBeVisible()
  const exited = await measureShell()
  expect(exited.height).toBeCloseTo(live.height, 0)
  expect(exited.y).toBeCloseTo(live.y, 0)
})

test('follows a submitted shell as its terminal opens', async ({ page }) => {
  const { shell } = await submitShell(page)
  await publishShellOutput(page, { waiting: true })
  await expect(shell.locator('.xterm-helper-textarea')).toBeAttached()
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight - scrollY - innerHeight,
      )
    )
    .toBeLessThanOrEqual(1)
  await expect(shell).toBeInViewport({ ratio: 1 })
})

for (const newerDraft of [false, true]) {
  test(`a submitted waiting shell respects composer focus (newerDraft=${newerDraft})`, async ({ page }) => {
    const { editor, shell } = await submitShell(page)
    if (newerDraft) await editor.fill('Next message')
    await publishShellOutput(page, { waiting: true })
    await scrollToTerminal(shell.locator('[data-slot="terminal-wrapper"]'))
    const input = shell.locator('.xterm-helper-textarea')
    await expect(input).toBeAttached()
    if (newerDraft) {
      await page.keyboard.insertText(' draft')
      await expect(editor).toHaveText('Next message draft')
    } else {
      await expect(input).toBeFocused()
      await exitSubmittedShell(page)
      await expect(editor).toBeFocused()
      await page.keyboard.insertText('Next message')
      await expect(editor).toHaveText('Next message')
    }
  })
}

async function exitSubmittedShell(page: Page, empty = false) {
  await page.evaluate((empty) => {
    window.dispatchEvent(
      new CustomEvent('publish-submitted-shell-output', {
        detail: empty ? 'empty-exit' : false,
      }),
    )
  }, empty)
}

test('a submitted shell keeps its terminal when it finishes without output', async ({ page }) => {
  const { shell, trigger } = await submitShell(page)
  const terminal = shell.locator('[data-slot="terminal-wrapper"]')
  const terminalHeight = () =>
    terminal.evaluate((element) => element.getBoundingClientRect().height)
  const initialHeight = await terminalHeight()
  await exitSubmittedShell(page, true)
  await expect(shell.getByRole('button', { name: 'Kill Terminal' }))
    .toBeDisabled()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(terminal.locator('[data-slot="terminal-text"]')).toBeVisible()
  await expect(terminal.getByText('(no output)')).toBeVisible()
  expect(await terminalHeight()).toBe(initialHeight)
})

test('a focused shell restores the hidden composer after an empty exit', async ({ page }) => {
  const { composer, editor, shell } = await submitShell(page)
  await publishShellOutput(page, { waiting: true })
  await scrollToTerminal(shell.locator('[data-slot="terminal-wrapper"]'))
  const input = shell.locator('.xterm-helper-textarea')
  await expect(input).toBeFocused()
  await page.mouse.move(120, 320)
  // Scroll outside the terminal and past the composer dock’s unstick distance.
  await page.mouse.wheel(0, -300)
  await expect(composer).not.toBeInViewport()
  await expect(input).toBeFocused()

  await exitSubmittedShell(page, true)
  await expect(shell.getByRole('button', { name: 'Kill Terminal' }))
    .toBeDisabled()
  await expect(input).toBeAttached()
  await expect(editor).toBeFocused()
  await expect(composer).toBeInViewport({ ratio: 1 })
  await expect(
    page.getByRole('button', { name: 'Scroll to bottom' }),
  ).toBeVisible()
})

test('a shell exit leaves focus on the control the user moved to', async ({ page }) => {
  const { shell, trigger } = await submitShell(page)
  await publishShellOutput(page, { waiting: true })
  await scrollToTerminal(shell.locator('[data-slot="terminal-wrapper"]'))
  const input = shell.locator('.xterm-helper-textarea')
  await expect(input).toBeFocused()
  await trigger.focus()
  await exitSubmittedShell(page)
  await expect(
    shell.getByRole('button', { name: 'Kill Terminal' }),
  ).toBeDisabled()
  await expect(trigger).toBeFocused()
})

test('shows only the scope for session and agent working directories', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&shellReports&shellCwd')
  await expect(
    page
      .locator('[data-tool-call-id="user"] [data-slot="shell-command-header"]')
      .getByText('cwd: workspace://scripts/', { exact: true }),
  ).toBeVisible()
  const work = page.getByRole('button', { name: /Expand work: Ran 2 commands/ })
  await work.click()
  const sessionBlock = page.locator('[data-tool-call-id="agent1"]')
  const agentBlock = page.locator('[data-tool-call-id="agent2"]')
  await sessionBlock.locator('[data-block-trigger]').click()
  await agentBlock.locator('[data-block-trigger]').click()
  await expect(
    sessionBlock
      .locator('[data-slot="shell-command-header"]')
      .getByText('cwd: session://', { exact: true }),
  ).toBeVisible()
  await expect(
    agentBlock
      .locator('[data-slot="shell-command-header"]')
      .getByText('cwd: agent://', { exact: true }),
  ).toBeVisible()
})

test('shows shell failures in the command status position', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&shellReports&failedShell')
  await page.getByRole('button', { name: /Expand work: Ran 2 commands/ }).click()

  const launch = page.locator('[data-tool-call-id="agent1"]')
  const background = page.locator('[data-tool-call-id="agent2"]')
  const launchTrigger = launch.locator('[data-block-trigger]')
  const backgroundTrigger = background.locator('[data-block-trigger]')
  await expect(launchTrigger.getByText('FAILED', { exact: true })).toBeVisible()
  await expect(backgroundTrigger).not.toContainText('#3')
  await expect(backgroundTrigger.getByText('FAILED', { exact: true }))
    .toBeVisible()
  await expect(background.getByText('BACKGROUND', { exact: true })).toHaveCount(0)
  await expect(launchTrigger).not.toContainText('•')
  await launchTrigger.click()
  await expect(
    launch.locator('[data-slot="shell-command-header"]'),
  ).toContainText('printf agent1')
  await expect(launch.getByText('Shell launch failed.', { exact: true }))
    .toBeVisible()
})

test('keeps the full-output button after loading shell output', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  await page.route('**/fixture-shell-output.json',
    (route) => route.fulfill({ json: { text: 'Complete shell output' } }))
  await page.goto('/?fixture=notes&id=notes&shellReports&storedShellOutput')
  await page.locator('[data-slot="work-block"]').last().click()
  const read = page.locator('[data-tool-call-id="poll-next"]')
  await read.locator('[data-block-trigger]').click()

  for (const id of ['user', 'poll-next']) {
    const shell = page.locator(`[data-tool-call-id="${id}"]`)
    await shell.getByRole('button', { name: 'Load full output' }).click()
    await expect(shell.locator('pre')).toHaveText('Complete shell output')
    await expect(shell.getByRole('button', { name: 'Full output loaded' }))
      .toBeDisabled()
  }
})

for (const grouped of [true, false]) {
  test(`a shell report follows agent text and jumps to collapsed work (grouped=${grouped})`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1280, height: 2000 })
    await page.goto(
      `/?fixture=notes&id=notes&shellReports${grouped ? '' : '&ungrouped'}`,
    )
    await expect(page.locator('[data-slot="message-header"]')).toHaveCount(
      grouped ? 2 : 4,
    )
    const report = page.locator(
      '[data-slot="message-row"][data-message-id="shell2"]',
    )
    const reportBlock = report.locator('[data-slot="shell-report-block"]')
    const reportTrigger = reportBlock.getByRole('button', {
      name: 'Shell job #3 finished',
    })
    await expect(reportTrigger).toBeVisible()
    const progress = page.getByText('Agent progress', { exact: true })
    await expect.poll(async () => {
      const progressBox = await progress.boundingBox()
      const reportBox = await reportTrigger.boundingBox()
      return Boolean(progressBox && reportBox && progressBox.y < reportBox.y)
    }).toBe(true)
    const work = page.locator('[data-slot="work-block"]')
    await expect(work).toHaveCount(2)
    await expect(work.first()).toContainText('Ran 2 commands')
    for (const block of await work.all()) await block.click()
    await expect(
      page.locator('[data-slot="virtualized-row-transition"][data-state]'),
    ).toHaveCount(0)
    await expect(report.first()).toHaveAttribute('data-role', 'assistant')

    await expect(page.locator('[data-slot="shell-group"]')).toHaveCount(0)
    const userShell = page.locator('[data-tool-call-id="user"]')
    const agent1 = page.locator('[data-tool-call-id="agent1"]')
    const agent2 = page.locator('[data-tool-call-id="agent2"]')
    const agent1Trigger = agent1.locator('[data-block-trigger]')
    const agent2Trigger = agent2.locator('[data-block-trigger]')
    await expect(agent1Trigger.locator('.shiki')).toHaveCount(0)
    await expect(agent1Trigger.locator('.text-shimmer')).toHaveCount(0)
    await expect(agent1Trigger).toHaveText(/^printf agent1/)
    const userHeader = userShell.locator('[data-slot="shell-command-header"]')
    const commandSelection = await userHeader.evaluate((header) => {
      const prompt = header.querySelector('span[aria-hidden]')
      const command = header.querySelector('[data-slot="shell-command"]')
      return {
        prompt: prompt ? getComputedStyle(prompt).userSelect : null,
        command: command ? getComputedStyle(command).userSelect : null,
      }
    })
    expect(commandSelection).toEqual({ prompt: 'none', command: 'text' })
    await agent1Trigger.focus()
    // macOS WebKit uses Option-Tab to include buttons in keyboard navigation.
    const macWebKit = browserName === 'webkit' && process.platform === 'darwin'
    await page.keyboard.press(macWebKit ? 'Alt+Tab' : 'Tab')
    await expect(agent2Trigger).toBeFocused()
    const output = page.locator('[data-tool-call-id="poll"]')
    const nextOutput = page.locator('[data-tool-call-id="poll-next"]')
    await expect(output.getByRole('button')).toHaveText(
      'Read output of shell job #3',
      { useInnerText: true },
    )
    await expect(nextOutput.getByRole('button')).toHaveText(
      'Read output of shell job #4',
      { useInnerText: true },
    )
    await work.first().click()
    await expect(work.first()).toHaveAttribute('aria-expanded', 'false')
    await output.getByRole('button').focus()
    await page.keyboard.press('Enter')
    await expect(work.first()).toHaveAttribute('aria-expanded', 'true')
    await expect(
      output.getByText('Command output', { exact: true }),
    ).toHaveCount(0)
    await nextOutput.getByRole('button').click()
    await expect(nextOutput.getByText('Next command output')).toBeVisible()
    await expect(userShell).toContainText('user output')
    await expect(agent2Trigger.getByText('DONE', { exact: true })).toBeVisible()
    await work.first().click()
    await expect(agent2Trigger).toHaveCount(0)
    await reportTrigger.click()
    await expect(page).toHaveURL(/message=shell1&messageSegment=0&messageTool=agent2/)
    await expect(work.first()).toHaveAttribute('aria-expanded', 'true')
    await expect(agent2Trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(agent2.getByText('Saved terminal output')).toBeVisible()
    await expect(reportBlock.locator('[data-slot="shell-command-header"]')).toHaveCount(0)
    await expect(reportBlock.getByText('Lint passed')).toHaveCount(0)
    await expect(page.locator('[data-slot="shell-block"]')).toHaveCount(5)
    await work.first().click()
    await expect(agent2Trigger).toHaveCount(0)
    await expect(reportTrigger).toBeVisible()
    if (grouped) {
      await expect(work.first()).toContainText('Ran 2 commands')
      await page.getByRole('button', { name: 'Seek report' }).click()
      await expect(work.first()).toHaveAttribute('aria-expanded', 'false')
      await expect(reportBlock).toBeInViewport()
      await expect(reportTrigger).not.toHaveAttribute('aria-expanded')
      await expect(nextOutput.getByText('Next command output')).toBeVisible()
    }
    if (grouped) {
      const durationFooter = page.locator('[data-slow="message-footer"]', {
        hasText: '2m26s',
      })
      await expect(durationFooter).toHaveCount(1)
    }
  })
}

test('an older shell report shows its original job number', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  await page.goto('/?fixture=notes&id=notes&shellReports&migratedShell')

  const report = page.locator('[data-slot="shell-report-block"]')
  await expect(report.getByRole('button', { name: 'Shell job #3 finished' }))
    .toBeVisible()
})

test('a report keeps its output when the original shell reference is missing', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  await page.goto('/?fixture=notes&id=notes&shellReports&missingShellReference')

  const report = page.locator('[data-slot="shell-report-block"]')
  const trigger = report.getByRole('button', { name: 'Shell job #3 finished' })
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.click()
  await expect(report.getByText('Lint passed')).toBeVisible()
  await expect(report.getByText('bun lint', { exact: true })).toHaveCount(0)
})

for (const source of ['terminal widget', 'output row'] as const) {
  const title = `jumps from the ${source} into collapsed combined work`
  test(title, async ({ page }) => {
    const fromWidget = source === 'terminal widget'
    if (fromWidget) {
      await mockClosingShellStream(page, 'Running command\r\n')
    }
    await page.setViewportSize({ width: 1100, height: 720 })
    await page.goto(
      '/?fixture=notes&id=notes&shellReports=combined&backgrounds',
    )
    const summaries = page.locator('[data-slot="work-block"]')
    const combined = summaries.filter({ hasText: '2 commands' })
    const toolCallId = fromWidget ? 'agent1' : 'agent2'
    const shell = page.locator(`[data-tool-call-id="${toolCallId}"]`)
    const trigger = shell.locator('[data-block-trigger]')
    await expect(combined).toHaveAttribute('aria-expanded', 'false')
    await expect(shell).toHaveCount(0)

    if (fromWidget) {
      await page.getByRole('button', { name: '1 running terminal' }).click()
      await page.getByRole('button', {
        name: 'Show terminal for printf agent1',
      })
        .click()
      await expect(page).toHaveURL(/message=shell-prelude&messageTool=agent1/)
    } else {
      await summaries.last().click()
      await page.getByRole('button', { name: 'Read output of shell job #3' }).click()
      await expect(page).toHaveURL(
        /message=shell1&messageSegment=0&messageTool=agent2/,
      )
    }

    await expect(combined).toHaveAttribute('aria-expanded', 'true')
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(trigger).toBeInViewport({ ratio: 1 })
  })
}

for (const migrated of [false, true]) {
  test(`an output read loads and opens its original command (migrated=${migrated})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1200 })
    await page.goto(
      `/?fixture=notes&id=notes&shellReports&unloadedShell${
        migrated ? '&migratedShell' : ''
      }`,
    )
    await page.locator('[data-slot="work-block"]').click()
    const original = page.locator('[data-tool-call-id="agent2"]')
    await expect(original).toHaveCount(0)
    await expect(
      page.locator('[data-slot="virtualized-row-transition"][data-state]'),
    ).toHaveCount(0)
    const read = page.getByRole('button', {
      name: 'Read output of shell job #3',
      exact: true,
    })
    await read.click()
    await expect(page).toHaveURL(
      /message=shell1&messageSegment=0&messageTool=agent2/,
    )
    await expect(original).toBeVisible()
    const trigger = original.locator('[data-block-trigger]')
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByText('Command output', { exact: true })).toHaveCount(
      0,
    )
    await expect(trigger).not.toContainText('#3')
    await expect(original.getByText('Saved terminal output')).toBeVisible()
    const highlight = page.locator('[data-slot="message-highlight"]')
    await expect(highlight).toBeVisible()
    await page.mouse.click(20, 200)
    await expect(highlight).toHaveCount(0)
  })
}
