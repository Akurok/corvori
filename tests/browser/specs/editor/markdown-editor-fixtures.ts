import type { Locator, Page } from '@playwright/test'
import type { Editor } from '@tiptap/core'

export type Surface = 'composer' | 'prompt' | 'plan' | 'message'

export async function openMarkdownEditor(page: Page, surface: Surface): Promise<Locator> {
  switch (surface) {
    case 'composer':
      await page.goto('/?fixture=notes&id=notes&composer')
      return page.locator('[data-slot="chat-box"] .ProseMirror')
    case 'prompt':
      await page.goto('/?fixture=provider-connections')
      await page.getByRole('button', { name: 'Change prompt' }).click()
      return page.getByRole('dialog', { name: 'Title prompt', exact: true })
        .getByRole('textbox')
    case 'plan':
      await page.goto('/?fixture=notes&id=notes&plan')
      await page.getByRole('button', { name: 'Inspect', exact: true }).click()
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      return page.locator('.ProseMirror')
    case 'message':
      await page.goto('/?fixture=script-menus&message=Starting')
      await page.getByRole('button', { name: 'Start editing' }).click()
      return page.locator('[data-slot="text-block"] .ProseMirror')
  }
}

type EditorElement = HTMLElement & { editor: Editor }

export async function pasteExternalText(editor: Locator, text: string, html?: string) {
  await editor.evaluate((element, { text, html }) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    if (html) clipboardData.setData('text/html', html)
    const event = new ClipboardEvent('paste', {
      clipboardData,
      bubbles: true,
      cancelable: true,
    })
    // Gecko does not expose a DataTransfer passed to a synthetic ClipboardEvent.
    if (!event.clipboardData?.getData('text/plain')) {
      Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    }
    element.dispatchEvent(event)
  }, { text, html })
}

export function setMarkdown(editor: Locator, markdown: string) {
  return editor.evaluate((element: EditorElement, markdown) => {
    element.editor.view.focus()
    element.editor.commands.setContent(markdown, { contentType: 'markdown' })
  }, markdown)
}

export function setBlockCaret(editor: Locator, index: number, offset = 0) {
  return editor.evaluate((element: EditorElement, { index, offset }) => {
    const current = element.editor
    const children = current.state.doc.children
    const start = children.slice(0, index).reduce((pos, node) => pos + node.nodeSize, 1)
    current.view.focus()
    current.commands.setTextSelection(start + offset)
  }, { index, offset })
}

export function readBlockCaret(editor: Locator) {
  return editor.evaluate((element: EditorElement) => {
    const { $head } = element.editor.state.selection
    return {
      block: $head.index(0),
      offset: $head.parentOffset,
      text: $head.parent.textContent,
    }
  })
}
