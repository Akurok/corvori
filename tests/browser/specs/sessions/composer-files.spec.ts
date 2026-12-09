import { ATTACHMENT_IMAGE_TARGET_BYTES, FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const picker = (page: Page) => page.locator('input[type="file"][name="attachment"]')
const viewer = (page: Page) => page.getByRole('dialog', { name: 'Media viewer' })
const dropOverlay = (page: Page) => page.locator('[data-slot="composer-file-drop"]')
const dropCursor = (page: Page) =>
  page.locator(
    '.prosemirror-dropcursor-block, .prosemirror-dropcursor-inline',
  )
const clipUrl = new URL('../../fixtures/media/clip.webm', import.meta.url)

async function imageFile(page: Page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 16
    return canvas.toDataURL('image/png').split(',')[1]
  })
  return {
    name: 'screen.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  }
}

function textTransfer(page: Page, filenames: string[]) {
  return page.evaluateHandle((names) => {
    const transfer = new DataTransfer()
    for (const name of names) {
      transfer.items.add(new File([name], name, { type: 'text/plain' }))
    }
    return transfer
  }, filenames)
}

const composer = (page: Page) => page.locator('[data-slot="chat-box"]')
const sendButton = (page: Page) =>
  composer(page).getByRole('button', { name: 'Send', exact: true })
const sendingButton = (page: Page) =>
  composer(page).getByRole('button', { name: 'Sending message' })
const embeddingDialog = (page: Page) =>
  page.getByRole('alertdialog', { name: 'Embed attachments?' })
const keepLocal = (page: Page) =>
  embeddingDialog(page).getByRole('button', { name: 'Keep local' })

async function openSendFixture(page: Page, userOnly = false) {
  await page.goto(
    'http://localhost:4178/?fixture=subagent-approvals&id=parent&deferSend'
      + (userOnly ? '&userOnly' : ''),
  )
  return composer(page).locator('[contenteditable="true"]')
}

test('only prompts to embed a clip when the session has an agent participant', async ({ page }) => {
  await page.route('**/composer-upload',
    (route) => route.fulfill({ json: { storageId: 'staged' } }))
  const clip = {
    name: 'sound.wav',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('524946462400000057415645', 'hex'),
  }

  const userOnly = await openSendFixture(page, true)
  await picker(page).setInputFiles(clip)
  await expect(composer(page).getByText('sound.wav')).toBeVisible()
  await userOnly.press('Enter')
  const mutations = page.getByTestId('approval-mutations')
  await expect(mutations).toContainText('"embed":false')
  await expect(embeddingDialog(page)).toBeHidden()
  await completeSend(page, true)

  const withAgent = await openSendFixture(page)
  await picker(page).setInputFiles(clip)
  await expect(composer(page).getByText('sound.wav')).toBeVisible()
  await withAgent.press('Enter')
  await embeddingDialog(page).getByRole('button', { name: 'Embed', exact: true })
    .click()
  await expect(mutations).toContainText('"embed":true')
  await completeSend(page, true)
})

function completeSend(page: Page, success: boolean) {
  return page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('complete-send', { detail }))
  }, success)
}

test('uses file bytes for composer and sent attachment previews', async ({ page }) => {
  await page.route('**/composer-upload',
    (route) => route.fulfill({ json: { storageId: 'staged' } }))
  const editor = await openSendFixture(page)
  const image = await imageFile(page)
  const zip = Buffer.alloc(22)
  zip.set([0x50, 0x4b, 0x05, 0x06])
  const comics = ['', 'application/vnd.comicbook+zip', 'image/png'].map(
    (mimeType, index) => ({
      name: `comic-${index}.cbz`,
      mimeType,
      buffer: zip,
    }),
  )
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>'
  await picker(page).setInputFiles([
    ...comics,
    { ...image, name: 'picture.bin', mimeType: 'text/plain' },
    {
      name: 'cover.svg',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(svg),
    },
    {
      name: 'broken.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(svg.replace('/>', '><')),
    },
  ])
  for (const { name } of comics) {
    await expect(composer(page).getByText(name)).toBeVisible()
    await expect(composer(page).getByRole('img', { name })).toHaveCount(0)
  }
  await expect(composer(page).getByRole('img', { name: 'picture.bin' }))
    .toBeVisible()
  await expect(composer(page).getByRole('img', { name: 'cover.svg' }))
    .toBeVisible()
  await expect(composer(page).getByText('broken.svg')).toBeVisible()

  await editor.fill('Send these attachments')
  await sendButton(page).click()
  await keepLocal(page).click()
  await expect(page.getByTestId('approval-mutations')).toContainText(
    '"embed":false',
  )
  await completeSend(page, true)
  const transcript = page.locator(
    '[data-message-id="sent-0"] [data-slot="file-block"]',
  )
  for (const { name } of comics) {
    await expect(transcript.getByText(name)).toBeVisible()
    await expect(transcript.getByRole('img', { name })).toHaveCount(0)
  }
  await expect(transcript.getByRole('img', { name: 'picture.bin' }))
    .toBeVisible()
  await expect(transcript.getByRole('img', { name: 'cover.svg' })).toBeVisible()
  await expect(transcript.getByText('broken.svg')).toBeVisible()
})

test('confirms a silent send and embeds only eligible files', async ({ page }) => {
  let uploads = 0
  await page.route('**/composer-upload',
    (route) => route.fulfill({ json: { storageId: `staged-${++uploads}` } }))
  const editor = await openSendFixture(page)
  const image = await imageFile(page)
  await picker(page).setInputFiles([
    {
      ...image,
      buffer: Buffer.concat([image.buffer, Buffer.alloc(ATTACHMENT_IMAGE_TARGET_BYTES)]),
    },
    {
      name: 'long.txt',
      mimeType: 'text/plain',
      buffer: Buffer.alloc(FILE_TEXT_MAX_BYTES + 1, 'a'),
    },
  ])
  await expect(composer(page).getByText('long.txt', { exact: true })).toBeVisible()
  await editor.fill('Draft with files')
  await editor.press('ControlOrMeta+Enter')
  const dialog = embeddingDialog(page)
  const mutations = page.getByTestId('approval-mutations')
  await expect(keepLocal(page)).toBeFocused()
  await expect(mutations).not.toContainText('chat:beginAttachmentSend')
  expect(uploads).toBe(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(editor).toHaveText('Draft with files')
  await expect(composer(page).getByText('long.txt', { exact: true })).toBeVisible()

  await editor.press('ControlOrMeta+Enter')
  await dialog.getByRole('button', { name: 'Embed', exact: true }).click()
  await expect(mutations).toContainText('chat:sendMessage')
  const calls = JSON.parse((await mutations.textContent()) ?? '[]')
  const send = calls.find(({ name }: { name: string }) => name === 'chat:sendMessage')
  expect(send.args.silent).toBe(true)
  expect(send.args.attachments.map(({ embed }: { embed: boolean }) => embed))
    .toEqual([true, false])
  await completeSend(page, true)
})

test('sends an oversized text attachment as a reference without a dialog', async ({ page }) => {
  await page.route('**/composer-upload',
    (route) => route.fulfill({ json: { storageId: 'staged' } }))
  const editor = await openSendFixture(page)
  await picker(page).setInputFiles({
    name: 'long.txt',
    mimeType: 'text/plain',
    buffer: Buffer.alloc(FILE_TEXT_MAX_BYTES + 1, 'a'),
  })
  await expect(composer(page).getByText('long.txt', { exact: true })).toBeVisible()
  await editor.press('Enter')
  await expect(page.getByTestId('approval-mutations')).toContainText('"embed":false')
  await expect(embeddingDialog(page)).toBeHidden()
  await completeSend(page, true)
})

test('offers scoped file mentions in a chat without a project', async ({ page }) => {
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&deferSend&scopedMentions',
  )
  const editor = composer(page).locator('[contenteditable="true"]')
  await editor.pressSequentially('@session://rep')
  const picker = page.locator('[data-slot="file-mention-picker"]')
  await expect(picker.getByText('report.txt', { exact: true })).toBeVisible()
  await expect(picker.getByText('session://', { exact: true })).toBeVisible()
  await editor.press('Enter')
  await expect(editor).toContainText('@session://report.txt')
})

test('picking a file keeps typing on the current composer line', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  const editor = composer(page).locator('[contenteditable="true"]')
  await editor.pressSequentially('## Review')
  const heading = editor.getByRole('heading', { name: 'Review' })
  await expect(heading).toBeVisible()

  await composer(page).getByRole('button', { name: 'Composer actions' }).click()
  const choosingFile = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: 'Add files' }).click()
  const chooser = await choosingFile
  await chooser.setFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('notes'),
  })
  await expect(
    composer(page).getByRole('button', { name: 'Preview notes.txt' }),
  ).toContainText('5 B')
  await expect(editor).toBeFocused()

  await page.keyboard.insertText(' these notes')
  await expect(editor.getByRole('heading')).toHaveText('## Review these notes')

  await composer(page)
    .getByRole('button', { name: 'Preview notes.txt' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'notes.txt' })
  await expect(dialog.getByLabel('Attachment text').locator('code')).toHaveText(
    'notes',
  )
  await expect(dialog.getByRole('button', { name: 'Load more' })).toHaveCount(0)
})

test('wraps large drafts and keeps file actions and the editor reachable', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 580 })
  await page.goto('/?fixture=empty-chat')
  const longName = `${'long-attachment-name-'.repeat(5)}.txt`
  const names = [
    longName,
    ...Array.from({ length: 9 }, (_, i) => `notes-${i}.txt`),
  ]
  await picker(page).setInputFiles(
    names.map((name) => ({
      name,
      mimeType: 'text/plain',
      buffer: Buffer.alloc(0),
    })),
  )

  const strip = composer(page).locator('[data-slot="file-strip"]')
  const fullName = strip.getByText(longName, { exact: true })
  await expect(fullName).toHaveAttribute('title', longName)
  await expect(
    strip.getByRole('button', { name: `Preview ${longName}` }),
  ).toContainText('0 B')
  await expect
    .poll(() => fullName.evaluate((element) => element.scrollWidth > element.clientWidth))
    .toBe(true)

  await expect
    .poll(() =>
      strip.evaluate((element) => ({
        hasVerticalOverflow: element.scrollHeight > element.clientHeight,
        hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
      }))
    )
    .toEqual({ hasVerticalOverflow: true, hasHorizontalOverflow: false })

  const remove = strip.getByRole('button', { name: 'Remove file notes-8.txt' })
  await remove.click()
  await expect(remove).toHaveCount(0)
  const editor = composer(page).locator('[contenteditable="true"]')
  await expect(editor).toBeInViewport()
  await editor.fill('Draft with files')
  await expect(editor).toHaveText('Draft with files')
})

test('shows a saved link preview after send, scroll remount, and reload', async ({ page }) => {
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&deferSend&savedPreview&history',
  )
  const editor = composer(page).locator('[contenteditable="true"]')
  await editor.fill('https://example.com')
  await sendButton(page).click()

  const preview = page.getByRole('link', { name: 'Preview for example.com' })
  await expect(sendingButton(page)).toBeVisible()
  await expect(preview).toHaveCount(0)

  await completeSend(page, true)
  const confirmed = page.locator('[data-message-id="sent-0"]')
  await expect(
    confirmed.getByRole('link', { name: 'https://example.com', exact: true }),
  ).toBeVisible()
  await expect(preview).toHaveCount(0)

  await page.evaluate(() => window.dispatchEvent(new Event('publish-link-preview')))
  await expect(preview).toBeInViewport()
  await page.mouse.move(600, 300)
  await page.mouse.wheel(0, -1500)
  await expect(preview).toHaveCount(0)
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(preview).toBeInViewport()

  await page.reload()
  await expect(preview).toBeInViewport()
  await editor.press('ArrowUp')
  const inlineEditor = confirmed.locator('[data-slot="editor"]')
  await expect(inlineEditor).toBeVisible()
  await expect(preview).toHaveCount(0)
  await inlineEditor.press('Escape')
  await expect(preview).toBeVisible()
})

test('shows mixed attachments immediately and keeps them visible through confirmation', async ({ page }) => {
  const upload = Promise.withResolvers<void>()
  await page.route('**/composer-upload', async (route) => {
    await upload.promise
    await route.fulfill({ json: { storageId: 'staged' } })
  })
  const editor = await openSendFixture(page)
  const image = await imageFile(page)
  const input = picker(page)
  await input.setInputFiles(image)
  await input.evaluate((element: HTMLInputElement) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['notes'], 'notes.log'))
    element.files = transfer.files
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(
    composer(page).getByRole('button', { name: 'Preview notes.log' }),
  ).toBeVisible()
  const submitted = page.getByText('Send these files', { exact: true })
  const files = page.locator('[data-slot="file-block"]')
  const preview = files.getByRole('img', { name: 'screen.png' })
  const notes = files.getByRole('button', { name: 'Preview notes.log' })
  let uploadingThumbnail
  try {
    await editor.fill('Send these files')
    await sendButton(page).click()
    await keepLocal(page).click()
    await expect(sendingButton(page)).toHaveCount(0)
    await expect(
      files.getByRole('progressbar', { name: 'Uploading screen.png' }),
    ).toBeVisible()
    await expect(
      files.getByRole('progressbar', { name: 'Uploading notes.log' }),
    ).toBeVisible()
    const pendingPicture = files.locator('[data-attachment-name="screen.png"]')
    await expect(
      pendingPicture.getByRole('button', { name: 'Discard message' }),
    ).toBeVisible()
    await expect(editor).toHaveText('')
    await expect(
      composer(page).locator('[data-slot="file-strip"]'),
    ).toHaveCount(0)
    await expect(submitted).toHaveCount(1)
    await expect(preview).toBeInViewport()
    await expect(preview).toHaveAttribute('src', /^blob:/)
    await expect(notes).toBeVisible()
    uploadingThumbnail = await preview.elementHandle()

    await editor.fill('Sent while the files upload')
    await sendButton(page).click()
    await expect(sendingButton(page)).toBeVisible()
    await completeSend(page, true)
    const later = page
      .locator('[data-message-id="sent-0"]')
      .getByText('Sent while the files upload')
    await expect(later).toBeVisible()
    await page.getByRole('button', { name: 'View child' }).click()
    await expect(submitted).toHaveCount(0)
    await page.getByRole('button', { name: 'View parent' }).click()
    await expect(submitted).toBeVisible()
    await expect(preview).toBeVisible()
    uploadingThumbnail = await preview.elementHandle()
  } finally {
    upload.resolve()
  }

  await expect(page.getByTestId('approval-mutations')).toContainText(
    'attachmentSendId',
  )
  const mutations = JSON.parse(
    (await page.getByTestId('approval-mutations').textContent()) ?? '[]',
  )
  expect(mutations).toContainEqual(
    expect.objectContaining({
      name: 'actions/attachments:confirm',
      args: expect.objectContaining({
        filename: 'notes.log',
      }),
    }),
  )
  await expect(submitted).toHaveCount(1)
  expect(
    await preview.evaluate(
      (image, previous) => image === previous,
      uploadingThumbnail,
    ),
  ).toBe(true)
  await expect(preview).toHaveAttribute('src', /^blob:/)
  await expect(notes).toBeVisible()

  await completeSend(page, true)
  await expect(
    page.locator('[data-message-id="sent-1"]').getByText('Send these files'),
  ).toBeVisible()
  await expect(preview).toHaveAttribute('src', /^blob:/)
  await expect(notes).toBeVisible()
  await expect(
    files.getByRole('button', { name: 'Discard message' }),
  ).toHaveCount(0)
  await expect(sendingButton(page)).toHaveCount(0)
  await expect(submitted).toHaveCount(1)

  const remote = Promise.withResolvers<void>()
  await page.route('**/composer-file/*', async (route) => {
    await remote.promise
    await route.fulfill({ contentType: image.mimeType, body: image.buffer })
  })
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('release-attachment-urls')))
    await expect(
      files.locator('[data-attachment-name="screen.png"]'),
    ).toHaveAttribute('data-attachment-url', /\/composer-file\//)
    await preview.click({ button: 'right' })
    await expect(
      page.getByRole('menuitem', { name: 'Download', exact: true }),
    ).toBeVisible()
    await expect(preview).toHaveAttribute('src', /^blob:/)
    await page.keyboard.press('Escape')
  } finally {
    remote.resolve()
  }
  await expect(preview).toHaveAttribute('src', /^blob:/)
})

test('collapses the composer strip when sending and restores it if registration fails', async ({ page }) => {
  await page.goto('/?fixture=subagent-approvals&id=parent&deferSend&deferRegistration') // prettier-ignore
  const editor = composer(page).locator('[contenteditable="true"]')
  await editor.fill('Restore my draft')
  await picker(page).setInputFiles({
    name: 'draft.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('draft attachment'),
  })
  const strip = composer(page).locator('[data-slot="file-strip"]')
  await strip.getByRole('button', { name: 'Remove file draft.txt' }).waitFor()
  await expect
    .poll(() =>
      strip.evaluate(
        (list) =>
          list.parentElement!.getBoundingClientRect().height
          >= list.getBoundingClientRect().height,
      )
    )
    .toBe(true)

  await sendButton(page).click()
  const choice = await keepLocal(page).elementHandle()
  const frames = await strip.evaluate((list, choice) => {
    const wrapper = list.parentElement!
    const composer = list.closest('[data-slot="chat-box"]')!
    const startHeight = wrapper.getBoundingClientRect().height
    const transcript = '[data-slot="file-block"] [data-attachment-name="draft.txt"]'
    let intermediateHeight = false
    let duplicated = false

    if (!(choice instanceof HTMLButtonElement)) throw new Error('Missing button')
    choice.click()
    return new Promise<{ intermediateHeight: boolean; duplicated: boolean }>(
      (resolve) => {
        const observe = () => {
          const height = wrapper.getBoundingClientRect().height
          intermediateHeight ||= height > 0 && height < startHeight
          const draftStrip = composer.querySelector('[data-slot="file-strip"]')
          if (draftStrip && document.querySelector(transcript)) {
            duplicated ||= getComputedStyle(draftStrip).visibility === 'visible'
          }
          if (wrapper.isConnected) requestAnimationFrame(observe)
          else resolve({ intermediateHeight, duplicated })
        }
        requestAnimationFrame(observe)
      },
    )
  }, choice)
  expect(frames).toEqual({ intermediateHeight: true, duplicated: false })
  const transcriptFile = page.locator(
    '[data-slot="file-block"] [data-attachment-name="draft.txt"]',
  ) // prettier-ignore
  await expect(transcriptFile).toBeVisible()
  await expect(editor).toHaveText('')
  await expect(sendingButton(page)).toBeVisible()

  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('complete-attachment-registration', { detail: false }),
    )
  )
  await expect(transcriptFile).toHaveCount(0)
  await expect(editor).toHaveText('Restore my draft')
  await expect(
    strip.getByRole('button', { name: 'Remove file draft.txt' }),
  ).toBeVisible()
})

test('retries final delivery with the staged file and leaves newer composer text intact', async ({ page }) => {
  let uploads = 0
  await page.route('**/composer-upload',
    (route) => route.fulfill({ json: { storageId: `staged-${++uploads}` } }))
  const editor = await openSendFixture(page)
  await picker(page).setInputFiles({
    name: 'restore.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('restore'),
  })
  await sendButton(page).click()
  await embeddingDialog(page).getByRole('button', { name: 'Embed', exact: true }).click()
  await expect(editor).toHaveText('')
  await editor.fill('New draft')
  const file = page.getByRole('button', { name: 'Preview restore.txt' })
  await expect(file).toBeVisible()
  await expect(page.getByTestId('approval-mutations')).toContainText(
    'attachmentSendId',
  )
  await completeSend(page, false)
  await expect(page.getByText('Fixture send failure')).toBeVisible()
  await expect(file).toHaveCount(1)
  await expect(editor).toHaveText('New draft')
  await page.getByRole('button', { name: 'Retry message' }).click()
  await expect(async () => {
    const mutations = await page.getByTestId('approval-mutations').textContent()
    const calls = JSON.parse(mutations ?? '[]').filter(
      ({ name }: { name: string }) => name === 'chat:sendMessage',
    )
    expect(calls).toHaveLength(2)
    expect(calls[0].args.attachments).toEqual(calls[1].args.attachments)
    expect(calls[1].args.attachments[0].embed).toBe(true)
  }).toPass()
  await completeSend(page, true)
  await expect(
    page.locator('[data-message-id="sent-0"]').first(),
  ).toBeAttached()
  expect(uploads).toBe(1)
})

test('keeps a failed file inline, retries only that file, and discards the pending message', async ({ page }) => {
  const attempts = new Map<string, number>()
  await page.route('**/composer-upload', async (route) => {
    const type = route.request().headers()['content-type']
    const attempt = (attempts.get(type) ?? 0) + 1
    attempts.set(type, attempt)
    await route.fulfill(
      type === 'application/octet-stream'
        ? { status: 500 }
        : { json: { storageId: 'staged' } },
    )
  })
  const editor = await openSendFixture(page)
  await picker(page).setInputFiles([
    { name: 'good.txt', mimeType: 'text/plain', buffer: Buffer.from('works') },
    {
      name: 'bad.txt',
      mimeType: 'text/markdown',
      buffer: Buffer.from([0]),
    },
  ])
  await sendButton(page).click()
  await keepLocal(page).click()
  await expect(editor).toHaveText('')
  const row = page.locator('[data-slot="file-block"]')
  const failed = row.locator('[data-attachment-name="bad.txt"]')
  await expect(row.getByText('good.txt')).toBeVisible()
  await expect(failed.getByText('Upload failed (HTTP 500)')).toBeVisible()
  await failed.getByRole('button', { name: 'Retry upload for bad.txt' }).click()
  await expect.poll(() => attempts.get('application/octet-stream')).toBe(2)
  await expect(failed.getByText('Upload failed (HTTP 500)')).toBeVisible()
  expect(attempts.get('text/plain')).toBe(1)
  await expect(
    row.getByRole('button', { name: 'Discard message' }),
  ).toHaveCount(1)
  await failed.getByRole('button', { name: 'Discard message' }).click()
  await expect(row).toHaveCount(0)
  await expect(page.getByTestId('approval-mutations')).toContainText(
    'chat:discardAttachmentSend',
  )
})

test('retries a failed send without replacing newer composer text', async ({ page }) => {
  const editor = await openSendFixture(page)
  await editor.fill('Original message')
  await sendButton(page).click()
  const original = page.getByText('Original message', { exact: true })
  await expect(original).toHaveCount(1)
  await expect(editor).toHaveText('')
  await editor.fill('New draft')
  await editor.press('Enter')
  await expect(sendingButton(page)).toBeDisabled()
  await completeSend(page, false)

  await expect(original).toHaveCount(0)
  await expect(editor).toHaveText('New draft')
  const retry = composer(page).getByRole('button', {
    name: 'Retry',
    exact: true,
  })
  await retry.click()
  await expect(original).toHaveCount(1)
  await completeSend(page, true)
  await expect(retry).toHaveCount(0)
  await expect(original).toHaveCount(1)
  await expect(editor).toHaveText('New draft')
})

test('navigates a mixed gallery in strip order and stops at both ends', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  const image = await imageFile(page)
  const buffer = await readFile(clipUrl)
  await picker(page).setInputFiles([
    image,
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') },
    { name: 'clip.webm', mimeType: 'video/webm', buffer },
    {
      name: 'broken.webm',
      mimeType: 'video/webm',
      buffer: Buffer.from('bad video'),
    },
    image,
  ])
  const editor = page.locator('[contenteditable="true"]')
  await editor.fill('/')
  await expect(page.locator('[data-slot="command-picker"]')).toBeVisible()

  const videoThumb = page.getByRole('button', { name: 'Open clip.webm' })
  await expect(videoThumb.getByRole('img')).toBeVisible()
  await videoThumb.click()
  const dialog = viewer(page)
  const video = dialog.locator('video')
  const previous = dialog.getByRole('button', { name: 'Previous media' })
  const next = dialog.getByRole('button', { name: 'Next media' })
  await expect(video).toHaveJSProperty('controls', true)
  await expect(video).toHaveJSProperty('muted', true)
  await expect(video).toHaveCSS('opacity', '1')
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0)
  await expect(video).toHaveJSProperty('paused', false)
  const playingVideo = await video.elementHandle()

  await page.keyboard.press('ArrowLeft')
  await expect(previous).toBeDisabled()
  expect(
    await playingVideo.evaluate((element: HTMLVideoElement) => element.paused),
  ).toBe(true)
  await expect(dialog.getByRole('img', { name: 'screen.png' })).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(previous).toBeDisabled()
  await next.click()
  await expect(video).toHaveJSProperty('paused', false)
  await page.keyboard.press('ArrowRight')
  await expect(next).toBeDisabled()
  await expect(dialog.getByRole('img', { name: 'screen.png' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(next).toBeDisabled()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(videoThumb).toBeFocused()
  await expect(editor).toHaveText('/')
  await expect(composer(page).getByText('broken.webm')).toBeVisible()
})

test('uses a blurred video placeholder until the first frame loads', async ({ page }) => {
  const buffer = await readFile(clipUrl)
  const { promise: waiting, resolve: releaseVideo } = Promise.withResolvers<void>()
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      if (this.closest('[data-slot="media-viewer"]')) {
        this.src = '/delayed-clip.webm'
      }
      return play.call(this)
    }
  })
  await page.route('**/delayed-clip.webm', async (route) => {
    await waiting
    await route.fulfill({ contentType: 'video/webm', body: buffer })
  })
  await page.goto('/?fixture=empty-chat')
  await picker(page).setInputFiles({
    name: 'clip.webm',
    mimeType: 'video/webm',
    buffer,
  })
  const thumbnail = page.getByRole('button', { name: 'Open clip.webm' })
  await expect(thumbnail.getByRole('img')).toBeVisible()
  await thumbnail.click()

  const preview = viewer(page).locator('[data-slot="lightbox-preview"]')
  const loading = viewer(page).getByRole('progressbar', { name: 'Loading' })
  const video = viewer(page).locator('video')
  try {
    await expect(video).toHaveAttribute('src', '/delayed-clip.webm')
    await expect(loading).toBeVisible()
    await expect(preview).toHaveCSS('filter', /blur\(/)
    await expect(preview).toHaveCSS('opacity', '1')
  } finally {
    releaseVideo()
  }
  await expect(loading).toBeHidden()
  await expect(preview).toHaveCount(0)
  await expect(video).toHaveCSS('filter', 'none')
})

test('opens a single-item viewer over the expanded composer', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  await picker(page).setInputFiles(await imageFile(page))
  await page.getByRole('button', { name: 'Full screen', exact: true }).click()
  const expanded = page.getByRole('dialog', { name: 'Expanded editor' })
  await expect(expanded).toBeVisible()
  const target = expanded.locator('[data-slot="fullscreen-overlay"]')
  const dataTransfer = await textTransfer(page, ['inside.txt'])
  await target.dispatchEvent('dragenter', { dataTransfer })
  await expect(expanded.locator(dropOverlay(page))).toBeVisible()
  await target.dispatchEvent('drop', { dataTransfer })
  await expect(
    expanded.getByRole('button', { name: 'Preview inside.txt' }),
  ).toBeVisible()

  const thumbnail = expanded.getByRole('button', { name: 'Open screen.png' })
  await thumbnail.click()
  const dialog = viewer(page)
  await expect(
    dialog.getByRole('button', { name: 'Close', exact: true }),
  ).toBeFocused()
  await expect(
    dialog.getByRole('button', { name: /^(Previous|Next) media$/ }),
  ).toHaveCount(0)

  const blocked = await textTransfer(page, ['blocked.txt'])
  await dialog.dispatchEvent('dragenter', { dataTransfer: blocked })
  await expect(dropOverlay(page)).toBeHidden()
  await dialog.dispatchEvent('drop', { dataTransfer: blocked })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(expanded).toBeVisible()
  await expect(thumbnail).toBeFocused()
  await expect(
    expanded.getByRole('button', { name: 'Preview blocked.txt' }),
  ).toHaveCount(0)

  await expanded.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(keepLocal(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(embeddingDialog(page)).toBeHidden()
  await expect(expanded.getByRole('button', { name: 'Preview inside.txt' }))
    .toBeVisible()
})

test('appends file drops from the chat and desktop sidebar and ignores link drags', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=empty-chat&withNavigation')
  const heading = page.getByRole('heading', { name: 'What’s on your mind?' })
  const composer = page.getByRole('region', { name: 'File upload drop zone' })
  const dataTransfer = await textTransfer(page, ['one.txt', 'two.txt'])
  await heading.dispatchEvent('dragenter', { dataTransfer })
  const overlay = composer.locator(dropOverlay(page))
  await expect(overlay).toBeInViewport()
  await heading.dispatchEvent('dragleave', { dataTransfer })
  await expect(dropOverlay(page)).toBeHidden()

  const editor = composer.locator('[contenteditable="true"]')
  const coords = await editor.evaluate((element) => {
    const { left, top } = element.getBoundingClientRect()
    return { clientX: left + 8, clientY: top + 2 }
  })
  await editor.dispatchEvent('dragover', { ...coords, dataTransfer })
  await expect(overlay).toBeVisible()
  await expect(dropCursor(page)).toHaveCount(0)
  await editor.dispatchEvent('dragleave', { dataTransfer })
  await expect(overlay).toBeHidden()

  const text = await page.evaluateHandle(() => {
    const transfer = new DataTransfer()
    transfer.setData('text/plain', 'dragged text')
    return transfer
  })
  await editor.dispatchEvent('dragover', { ...coords, dataTransfer: text })
  await expect(dropCursor(page)).toBeVisible()
  await expect(overlay).toBeHidden()
  await editor.dispatchEvent('dragleave', { dataTransfer: text })

  await heading.dispatchEvent('dragenter', { dataTransfer })
  await heading.dispatchEvent('drop', { dataTransfer })

  const files = page.getByText(/^(one|two|three)\.txt$/)
  await expect(files).toHaveText(['one.txt', 'two.txt'])
  const sidebar = page.locator('[data-slot="sidebar-panel"][data-side="left"]')
  const last = await textTransfer(page, ['three.txt'])
  await sidebar.dispatchEvent('dragenter', { dataTransfer: last })
  await expect(dropOverlay(page)).toBeVisible()
  await sidebar.dispatchEvent('drop', { dataTransfer: last })
  await expect(files).toHaveText(['one.txt', 'two.txt', 'three.txt'])
  await expect(dropOverlay(page)).toBeHidden()

  const handled = await heading.evaluate((element) => {
    const transfer = new DataTransfer()
    transfer.setData('text/uri-list', 'https://example.test/')
    return ['dragenter', 'dragover', 'drop'].some((type) => {
      const event = new DragEvent(type, {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
      })
      return !element.dispatchEvent(event)
    })
  })
  expect(handled).toBe(false)
  await expect(dropOverlay(page)).toBeHidden()
  await expect(files).toHaveCount(3)
})

test('attaches files dropped directly on composer text', async ({ page }) => {
  await page.goto('/?fixture=empty-chat')
  const editor = composer(page).locator('[contenteditable="true"]')
  await editor.fill('Keep this draft')
  const dataTransfer = await textTransfer(page, ['over-text.txt'])
  const paragraph = editor.locator('p').first()

  const drag = (type: 'dragover' | 'drop') =>
    paragraph.evaluate((element, { type, dataTransfer }) => {
      const { left, top } = element.getBoundingClientRect()
      element.firstChild!.dispatchEvent(new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: left + 8,
        clientY: top + 2,
        dataTransfer,
      }))
    }, { type, dataTransfer })

  await drag('dragover')
  await expect(dropOverlay(page)).toBeVisible()
  await expect(dropCursor(page)).toHaveCount(0)
  await drag('drop')
  await expect(page.getByRole('button', { name: 'Preview over-text.txt' })).toBeVisible()
  await expect(editor).toHaveText('Keep this draft')
})

test('keeps attachment-only drafts and blocks drops only during review', async ({ page }) => {
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&history&delayedApprovals',
  )
  const composer = page.locator('[data-slot="chat-box"]')
  await expect(composer).toBeInViewport()
  await page.mouse.move(500, 300)
  await page.mouse.wheel(0, -4000)
  await expect(composer).toHaveAttribute('inert', '')
  const target = page.locator('[data-slot="chat-layout"]')
  const dataTransfer = await textTransfer(page, ['offscreen.txt'])
  await target.dispatchEvent('dragenter', { dataTransfer })
  await expect(dropOverlay(page)).toBeVisible()
  await expect(dropOverlay(page)).not.toBeInViewport()
  await target.dispatchEvent('drop', { dataTransfer })
  await expect(
    composer.getByRole('button', { name: 'Preview offscreen.txt' }),
  ).toBeInViewport()

  await page.evaluate(() => window.dispatchEvent(new Event('release-approvals')))
  const review = page.getByRole('button', {
    name: 'Review approval',
    exact: true,
  })
  const picker = page.locator('[data-slot="tool-approval-picker"]')
  await expect(review).toBeVisible()
  await expect(picker).toHaveCount(0)

  const deferred = await textTransfer(page, ['deferred.txt'])
  await target.dispatchEvent('drop', { dataTransfer: deferred })
  await expect(
    composer.getByRole('button', { name: 'Preview deferred.txt' }),
  ).toBeInViewport()
  await review.click()
  await expect(picker).toBeVisible()
  const blocked = await textTransfer(page, ['blocked.txt'])
  await target.dispatchEvent('dragenter', { dataTransfer: blocked })
  await expect(dropOverlay(page)).toBeHidden()
  await target.dispatchEvent('drop', { dataTransfer: blocked })
  await expect(page.getByText('blocked.txt', { exact: true })).toHaveCount(0)

  await picker.getByRole('button', { name: 'Hide', exact: true }).click()
  await expect(
    composer.getByRole('button', { name: 'Preview offscreen.txt' }),
  ).toBeInViewport()
  await expect(
    composer.getByRole('button', { name: 'Preview deferred.txt' }),
  ).toBeInViewport()
})

test('keeps pending approval accessible with the dock hidden or visible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/?fixture=subagent-approvals&id=parent&history&delayedApprovals&typing=5',
  )
  const composer = page.locator('[data-slot="chat-box"]')
  await expect(composer).toBeInViewport()
  await page.mouse.move(200, 300)
  await page.mouse.wheel(0, -4000)
  await expect(composer).toHaveAttribute('inert', '')

  await page.evaluate(() => window.dispatchEvent(new Event('release-approvals')))
  const review = page.getByRole('button', {
    name: 'Review approval',
    exact: true,
  })
  await expect(review).toBeInViewport()
  const toolbar = page.locator('[data-slot="chat-toolbar"]')
  async function expectReviewBesideToolbar() {
    await expect(toolbar).toBeInViewport()
    await expect(async () => {
      const reviewBounds = (await review.boundingBox())!
      const toolbarBounds = (await toolbar.boundingBox())!
      expect(reviewBounds.x + reviewBounds.width).toBeLessThan(toolbarBounds.x)
    }).toPass({ timeout: 3000 })
  }
  await expectReviewBesideToolbar()

  const activity = page.getByRole('status', {
    name: 'Alice, Bob, Carol, Dave, Eve are typing',
  })
  await expect(activity).toBeInViewport()
  const reviewBounds = (await review.boundingBox())!
  const activityBounds = (await activity.boundingBox())!
  expect(reviewBounds.y + reviewBounds.height).toBeLessThanOrEqual(
    activityBounds.y,
  )
  await review.click()
  const picker = page.locator('[data-slot="tool-approval-picker"]')
  await expect(picker).toBeInViewport()
  await picker.getByRole('button', { name: 'Hide', exact: true }).click()
  const editor = composer.locator('[contenteditable="true"]')
  await expect(editor).toBeFocused()

  await editor.fill('Keep the composer docked')
  await page.mouse.move(200, 300)
  await page.mouse.wheel(0, -4000)
  await expect(composer).toBeInViewport()
  const dockRow = page.locator('[data-slot="dock-widgets"]')
  await expect(
    dockRow.getByRole('button', { name: 'Review approval' }),
  ).toBeInViewport()
  await expect(
    dockRow.getByRole('button', { name: 'Scroll to bottom' }),
  ).toBeInViewport()
  await expectReviewBesideToolbar()
})
