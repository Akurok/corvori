import type { AnsiLine, AnsiScan } from '@cv/core/shell/ansi-scanner'
import { createAnsiScanner } from '@cv/core/shell/ansi-scanner'

import { SCROLLBACK_LINES } from './terminal-feed'

const PIN_SLACK_PX = 4
const CHARS_PER_FRAME = 2048
const LINES_PER_FRAME = 64

export type TextTerminal = {
  write: (data: string) => void
  replay: (data: string) => void
  clear: () => void
  fit: () => void
  /** Writes anything buffered before the elements mounted. */
  flush: () => void
}

export type TextTerminalElements = {
  /** The scrolling viewport. */
  scroll: () => HTMLElement | null
  /** The block the rendered lines are appended to. */
  lines: () => HTMLElement | null
  trackPendingLayout?: () => () => void
}

type StagedOutput = {
  fragment: DocumentFragment
  line: HTMLElement
  remaining: string
}

/** Imperative terminal text renderer. Kept outside React for performance. */
export function createTextTerminal(
  elements: TextTerminalElements,
): TextTerminal {
  const scanner = createAnsiScanner()
  let pending: string | null = null
  let frame = 0
  let endLayout: (() => void) | undefined
  let staged: StagedOutput | null = null
  let openLine: HTMLElement | null = null
  let replace = false

  const commit = (parent: HTMLElement, output: StagedOutput) => {
    const viewport = elements.scroll()
    const pinned = !replace && isPinned(viewport)
    if (replace || output.fragment.childElementCount >= SCROLLBACK_LINES) {
      parent.replaceChildren(output.fragment)
    } else {
      openLine?.remove()
      parent.appendChild(output.fragment)
      trim(parent)
    }
    openLine = output.line
    if (viewport) {
      if (replace) viewport.scrollTop = 0
      else if (pinned) viewport.scrollTop = viewport.scrollHeight
    }
  }

  const finish = () => {
    staged = null
    replace = false
    elements.scroll()?.removeAttribute('aria-busy')
    endLayout?.()
    endLayout = undefined
  }

  const flush = () => {
    if (frame) return
    const parent = elements.lines()
    if (!parent) return

    if (!staged) {
      if (pending === null) return
      const fragment = parent.ownerDocument.createDocumentFragment()
      staged = { fragment, line: appendLine(fragment), remaining: pending }
      pending = null
    }
    const end = batchEnd(staged.remaining)
    stageLines(staged, scanner.push(staged.remaining.slice(0, end)))
    staged.remaining = staged.remaining.slice(end)
    if (staged.remaining) {
      if (!parent.firstChild) elements.scroll()?.setAttribute('aria-busy', 'true')
      endLayout ??= elements.trackPendingLayout?.()
    } else {
      commit(parent, staged)
      finish()
      // Publish this snapshot even if new live writes arrived during replay.
      if (pending === null) return
    }
    frame = requestAnimationFrame(() => {
      frame = 0
      flush()
    })
  }

  const reset = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    pending = null
    finish()
    scanner.reset()
  }

  return {
    write(data) {
      pending = (pending ?? '') + data
      flush()
    },
    replay(data) {
      reset()
      replace = true
      pending = data
      flush()
    },
    clear() {
      reset()
      openLine = null
      elements.lines()?.replaceChildren()
    },
    fit: () => {},
    flush,
  }
}

/** Bounds both parser work and the number of DOM lines built at once. */
function batchEnd(data: string) {
  const end = Math.min(data.length, CHARS_PER_FRAME)
  let newlines = 0
  for (let i = 0; i < end; i++) {
    if (data[i] === '\n' && ++newlines === LINES_PER_FRAME) return i + 1
  }
  return end
}

function stageLines(output: StagedOutput, { completed, current }: AnsiScan) {
  for (const ansi of completed) {
    renderLine(output.line, ansi)
    output.line = appendLine(output.fragment)
  }
  renderLine(output.line, current)
  trim(output.fragment)
}

function appendLine(parent: DocumentFragment): HTMLElement {
  const line = parent.ownerDocument.createElement('div')
  // Keeps blank lines from collapsing.
  line.style.minHeight = '1lh'
  parent.appendChild(line)
  return line
}

function trim(parent: HTMLElement | DocumentFragment) {
  while (parent.childElementCount > SCROLLBACK_LINES && parent.firstChild) {
    parent.removeChild(parent.firstChild)
  }
}

function renderLine(line: HTMLElement, ansi: AnsiLine[]): void {
  line.replaceChildren(...ansi.map((ansi) => toNode(line.ownerDocument, ansi)))
}

function toNode(document: Document, ansi: AnsiLine): Node {
  const { fg, bg, bold, dim, italic, underline, strike } = ansi.style
  if (!fg && !bg && !bold && !dim && !italic && !underline && !strike) {
    return document.createTextNode(ansi.text)
  }

  const span = document.createElement('span')
  span.textContent = ansi.text
  if (fg) span.style.color = fg
  if (bg) span.style.backgroundColor = bg
  if (bold) span.style.fontWeight = '600'
  if (dim) span.style.opacity = '0.65'
  if (italic) span.style.fontStyle = 'italic'

  const decoration = [underline && 'underline', strike && 'line-through']
    .filter(Boolean)
    .join(' ')
  if (decoration) span.style.textDecoration = decoration
  return span
}

function isPinned(element: HTMLElement | null): boolean {
  if (!element) return true
  const { scrollTop, clientHeight, scrollHeight } = element
  return scrollTop + clientHeight >= scrollHeight - PIN_SLACK_PX
}
