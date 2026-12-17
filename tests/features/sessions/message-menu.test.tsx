/// <reference types="bun-types" />
import { DeleteConfirmationProvider } from '@/components/chat/messages/context-menu/delete-confirmations'
import { createWholeMessageSelection, type DeletionResult, resolveDeletionTarget, withWholeMessage } from '@/components/chat/messages/context-menu/deletion-target'
import { HeaderThoughtMenu } from '@/components/chat/messages/context-menu/header-thought-menu'
import { CopyMenu, DeleteMenu, EditMenu } from '@/components/chat/messages/context-menu/message-menu-items'
import { getMessageContextMenuState, type GroupScope, textBlockHighlight } from '@/components/chat/messages/context-menu/message-menu-state'
import { resolveMessageTarget, TargetActions } from '@/components/chat/messages/context-menu/target-actions'
import { useMenuHighlight } from '@/components/chat/messages/context-menu/use-menu-highlight'
import { type HighlightSelection, MessageHighlightLayer, MessageHighlightProvider, useMessageHighlight, useMessageHighlightRef } from '@/components/chat/messages/message-highlight-context'
import { ContextMenu } from '@/components/ui/context-menu'
import type { MessageRecord } from '@/lib/chat'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import type { UIMessage } from 'ai'
import { afterEach, expect, test } from 'bun:test'
import { act, type ReactNode, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { message, text, tool } from '~/tests/helpers/work-layout'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

let container: HTMLElement | undefined
let root: Root | undefined

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

function openContextMenu(content: ReactNode) {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  act(() => {
    root?.render(
      <ContextMenu>
        <ContextMenu.Trigger>
          <span>Message</span>
        </ContextMenu.Trigger>
        <ContextMenu.Content>
          {content}
          <ContextMenu.Item>Anchor</ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu>,
    )
  })

  act(() => {
    container?.querySelector('span')?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 40,
        clientY: 40,
      }),
    )
  })

  const menu = document.querySelector('[role="menu"]')!
  const topLevelItems = Array.from(menu.querySelectorAll('button')).map((btn) =>
    btn.textContent?.trim()
  )
  return { menu, topLevelItems }
}

function openSubmenuItems(menu: Element) {
  const subTrigger = menu.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
  expect(subTrigger).not.toBeNull()
  act(() => subTrigger?.click())
  const menus = document.querySelectorAll('[role="menu"]')
  expect(menus).toHaveLength(2)
  return Array.from(menus[1]!.querySelectorAll('button')).map((btn) =>
    btn.textContent?.trim()
  )
}

function renderEditMenu(msg: UIMessage, scope: GroupScope | null, canMutate = true) {
  const slices = segmentGroupsFor(msg, undefined)
  const state = getMessageContextMenuState(msg, slices, undefined, scope, canMutate)
  const result = openContextMenu(
    <EditMenu
      edit={state.edit}
      onEditBlock={() => {}}
      onEditMessage={() => {}}
    />,
  )
  return { state, ...result }
}

function renderDeleteMenu(result: DeletionResult) {
  return openContextMenu(
    result.deletion
      ? (
        <DeleteMenu
          deletion={result.deletion}
          wholeMessage={result.wholeMessage?.deletion}
          onDelete={() => {}}
        />
      )
      : null,
  )
}

test('flattens Edit Message when a structured message menu targets a non-text scope', () => {
  const msg = message([tool('read', 't1'), text('Final answer')], 'm1')
  const { topLevelItems } = renderEditMenu(msg, null)

  expect(topLevelItems).toEqual(['Edit Message', 'Anchor'])
  expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull()
})

test('flattens Edit Block when a multi-text message targets a text block', () => {
  const msg = message([text('First'), tool('read', 't1'), text('Second')], 'm2')
  const { topLevelItems } = renderEditMenu(msg, { segmentIndex: 0, groupIndex: 2 })

  expect(topLevelItems).toEqual(['Edit Block', 'Anchor'])
  expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull()
})

test('nests Edit Block and Edit Message in a submenu only when both exist', () => {
  const msg = message([tool('read', 't1'), text('Final answer')], 'm3')
  const { menu, topLevelItems } = renderEditMenu(msg, { segmentIndex: 0, groupIndex: 1 })

  expect(topLevelItems).toEqual(['Edit', 'Anchor'])
  const subTrigger = menu.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
  expect(subTrigger?.textContent?.trim()).toBe('Edit')

  act(() => subTrigger?.click())
  const menus = document.querySelectorAll('[role="menu"]')
  expect(menus).toHaveLength(2)
  const subItems = Array.from(menus[1]!.querySelectorAll('button')).map((btn) =>
    btn.textContent?.trim()
  )
  expect(subItems).toEqual(['Edit Block', 'Edit Message'])
})

test('omits edit actions when neither block nor message edit is available', () => {
  const msg = message([text('First'), tool('read', 't1'), text('Second')], 'm4')
  const { topLevelItems } = renderEditMenu(msg, null)

  expect(topLevelItems).toEqual(['Anchor'])
})

const record = {
  sender: { type: 'agent', id: 'code' },
  selectedVersion: 1,
} as MessageRecord

function groupRow(messageId: string, groupIndex: number): MessageRow {
  return {
    key: `${messageId}:0:${groupIndex}`,
    kind: 'group',
    messageId,
    segmentIndex: 0,
    groupIndex,
  }
}

test('nests Delete Block and Delete Message for blocks in multi-step messages', () => {
  const msg = message([tool('read', 't1'), text('Final answer')], 'm5')
  const scope = { segmentIndex: 0, groupIndex: 1 }
  const result = resolveDeletionTarget({
    message: msg,
    row: groupRow(msg.id, 1),
    record,
    slices: segmentGroupsFor(msg, record),
    scope,
  })

  expect(result.wholeMessage?.highlight).toEqual({ messageIds: new Set(['m5']) })
  const { menu, topLevelItems } = renderDeleteMenu(result)
  expect(topLevelItems).toEqual(['Delete', 'Anchor'])
  expect(openSubmenuItems(menu)).toEqual(['Delete Block', 'Delete Message'])
})

test('nests Delete Attachment and Delete Message when right-clicking a file tile', () => {
  const filePart = {
    type: 'file',
    url: 'https://example.com/a.png',
    mediaType: 'image/png',
    filename: 'a.png',
  } as UIMessage['parts'][number]
  const msg = message([filePart, text('Caption')], 'm6')
  const tile = document.createElement('div')
  tile.dataset.attachmentIndex = '0'
  tile.dataset.attachmentName = 'a.png'

  const result = resolveDeletionTarget({
    message: msg,
    row: groupRow(msg.id, 0),
    record,
    slices: segmentGroupsFor(msg, record),
    scope: { segmentIndex: 0, groupIndex: 0 },
    tile,
  })

  expect(result.wholeMessage?.highlight).toEqual({ messageIds: new Set(['m6']) })
  const { menu, topLevelItems } = renderDeleteMenu(result)
  expect(topLevelItems).toEqual(['Delete', 'Anchor'])
  expect(openSubmenuItems(menu)).toEqual(['Delete Attachment', 'Delete Message'])
})

test('keeps Delete Message flat for a single-step message and as a fallback when scoped deletion is unavailable', () => {
  const simple = message([text('Only text')], 'm7')
  const simpleResult = resolveDeletionTarget({
    message: simple,
    row: groupRow(simple.id, 0),
    record,
    slices: segmentGroupsFor(simple, record),
    scope: { segmentIndex: 0, groupIndex: 0 },
  })
  expect(simpleResult.wholeMessage).toBeUndefined()
  const first = renderDeleteMenu(simpleResult)
  expect(first.topLevelItems).toEqual(['Delete Message', 'Anchor'])

  act(() => root?.unmount())
  container?.remove()

  const fallback = withWholeMessage(
    { highlight: { workId: 'w1' }, deletion: null },
    createWholeMessageSelection('m8', record),
  )
  expect(fallback.highlight).toEqual({ workId: 'w1' })
  const second = renderDeleteMenu(fallback)
  expect(second.topLevelItems).toEqual(['Delete Message', 'Anchor'])
})

test('resolves exact rendered text block targets for message Copy and Edit previews', () => {
  const toolOnly = message([tool('read', 't1')], 'm9')
  expect(textBlockHighlight(toolOnly.id, segmentGroupsFor(toolOnly, undefined)))
    .toBeNull()

  const singleText = message([tool('read', 't1'), text('Final answer')], 'm10')
  expect(textBlockHighlight(singleText.id, segmentGroupsFor(singleText, undefined)))
    .toEqual({ messageId: 'm10', segmentIndex: 0, groupIndex: 1 })

  const multiText = message(
    [text('Intro'), tool('read', 't1'), text('   '), text('Outro')],
    'm11',
  )
  expect(textBlockHighlight(multiText.id, segmentGroupsFor(multiText, undefined)))
    .toEqual({
      targets: [
        { messageId: 'm11', segmentIndex: 0, groupIndex: 0 },
        { messageId: 'm11', segmentIndex: 0, groupIndex: 3 },
      ],
    })
})

test('EditMenu and CopyMenu fire hover/focus preview callbacks for message items only when not copying a selection', () => {
  const editEvents: boolean[] = []
  const copyEvents: boolean[] = []
  const { menu } = openContextMenu(
    <>
      <EditMenu
        edit={{ messageText: 'Final answer' }}
        onEditBlock={() => {}}
        onEditMessage={() => {}}
        onPreviewMessage={(active) => editEvents.push(active)}
      />
      <CopyMenu
        blockText='Block text'
        messageText='Full text'
        hasSelection={false}
        onPreviewMessage={(active) => copyEvents.push(active)}
      />
    </>,
  )

  const editBtn = Array.from(menu.querySelectorAll('button')).find(
    (btn) => btn.textContent?.trim() === 'Edit Message',
  )!
  act(() => editBtn.focus())
  act(() => editBtn.blur())
  expect(editEvents).toEqual([true, false])

  openSubmenuItems(menu)
  const copyMsgBtn = Array.from(
    document.querySelectorAll('[role="menu"]')[1]!.querySelectorAll('button'),
  ).find((btn) => btn.textContent?.trim() === 'Copy Message')!
  act(() => copyMsgBtn.focus())
  act(() => copyMsgBtn.blur())
  expect(copyEvents).toEqual([true, false])

  act(() => root?.unmount())
  container?.remove()

  const selectionEvents: boolean[] = []
  const selectionMenu = openContextMenu(
    <CopyMenu
      messageText='Selected'
      hasSelection
      onPreviewMessage={(active) => selectionEvents.push(active)}
    />,
  )
  const selBtn = Array.from(selectionMenu.menu.querySelectorAll('button')).find(
    (btn) => btn.textContent?.trim() === 'Copy Selection',
  )!
  act(() => selBtn.focus())
  act(() => selBtn.blur())
  expect(selectionEvents).toEqual([])
})

test('HeaderThoughtMenu opens only on thought toggle or content and targets header surface', () => {
  const thoughtPart: ReasoningPart = {
    type: 'reasoning',
    text: 'Internal reasoning',
    state: 'done',
  }
  const msg = message([thoughtPart, text('Visible answer')], 'm12')
  const headerRow: Extract<MessageRow, { kind: 'header' }> = {
    key: 'h:m12',
    kind: 'header',
    messageId: 'm12',
    reasoning: [{ messageId: 'm12', segmentIndex: 0, groupIndex: 0 }],
  }

  const deletion = resolveDeletionTarget({
    message: msg,
    row: headerRow,
    record,
    slices: segmentGroupsFor(msg, record),
    scope: { segmentIndex: 0, groupIndex: 0 },
  })
  expect(deletion.highlight).toEqual({
    messageId: 'm12',
    segmentIndex: 0,
    groupIndex: 0,
    surface: 'header',
  })
  expect(deletion.deletion?.kind).toBe('block')
  expect(deletion.wholeMessage).toBeUndefined()

  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  act(() => {
    root?.render(
      <MessageHighlightProvider>
        <DeleteConfirmationProvider onError={() => {}}>
          <HeaderThoughtMenu
            message={msg}
            record={record}
            row={headerRow}
            part={thoughtPart}
            segmentIndex={0}
            groupIndex={0}
            canMutate
          >
            <div>
              <span data-slot='sender-name'>Code</span>
              <button type='button' data-slot='reasoning-highlight'>
                Thought for 1s
              </button>
              <div data-slot='reasoning-content'>Internal reasoning</div>
            </div>
          </HeaderThoughtMenu>
        </DeleteConfirmationProvider>
      </MessageHighlightProvider>,
    )
  })

  const rightClick = (selector: string) =>
    act(() => {
      container?.querySelector(selector)?.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: 40,
          clientY: 40,
        }),
      )
    })

  rightClick('[data-slot="sender-name"]')
  expect(document.querySelector('[role="menu"]')).toBeNull()

  rightClick('[data-slot="reasoning-highlight"]')
  const toggleItems = Array.from(
    document.querySelector('[role="menu"]')!.querySelectorAll('button'),
  ).map((btn) => btn.textContent?.trim())
  expect(toggleItems).toEqual(['Copy Block', 'Delete Block'])
  expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull()

  rightClick('[data-slot="sender-name"]')
  expect(document.querySelector('[role="menu"]')).toBeNull()

  rightClick('[data-slot="reasoning-content"]')
  const contentItems = Array.from(
    document.querySelector('[role="menu"]')!.querySelectorAll('button'),
  ).map((btn) => btn.textContent?.trim())
  expect(contentItems).toEqual(['Copy Block', 'Delete Block'])
  expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull()
})

test('closing Copy submenu does not clear Edit Message preview for a non-text block', async () => {
  const blockTarget: HighlightSelection = {
    messageId: 'm13',
    segmentIndex: 0,
    groupIndex: 0,
  }
  const messageTarget: HighlightSelection = {
    messageId: 'm13',
    segmentIndex: 0,
    groupIndex: 1,
  }
  const highlight: { current: HighlightSelection | null } = { current: null }

  function MenuHarness() {
    const { onOpenChange, preview } = useMenuHighlight(blockTarget)
    highlight.current = useMessageHighlight()?.target ?? null
    const previewMessage = (active: boolean, source?: unknown) =>
      preview(messageTarget, active, source)

    return (
      <ContextMenu onOpenChange={onOpenChange}>
        <ContextMenu.Trigger>
          <span>Reasoning block</span>
        </ContextMenu.Trigger>
        <ContextMenu.Content>
          <EditMenu
            edit={{ messageText: 'Final answer' }}
            onEditBlock={() => {}}
            onEditMessage={() => {}}
            onPreviewMessage={previewMessage}
          />
          <CopyMenu
            blockText='Thought text'
            messageText='Final answer'
            hasSelection={false}
            onPreviewMessage={previewMessage}
          />
        </ContextMenu.Content>
      </ContextMenu>
    )
  }

  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  act(() => {
    root?.render(
      <MessageHighlightProvider>
        <MenuHarness />
      </MessageHighlightProvider>,
    )
  })

  act(() => {
    container?.querySelector('span')?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 40,
        clientY: 40,
      }),
    )
  })
  expect(highlight.current).toEqual(blockTarget)

  const menu = document.querySelector('[role="menu"]')!
  const buttons = Array.from(menu.querySelectorAll('button'))
  const editButton = buttons.find((btn) => btn.textContent?.trim() === 'Edit Message')!
  const copyTrigger = buttons.find((btn) => btn.textContent?.trim() === 'Copy')!

  const pointerEvent = (
    type: 'pointerover' | 'pointerout',
    relatedTarget: EventTarget | null = null,
  ) => {
    const event = new MouseEvent(type, { bubbles: true, relatedTarget })
    Object.defineProperty(event, 'pointerType', { value: 'mouse' })
    return event
  }

  // Hover Copy to open submenu, then leave Copy and move onto Edit Message
  act(() => copyTrigger.dispatchEvent(pointerEvent('pointerover')))
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2)

  act(() => {
    copyTrigger.dispatchEvent(pointerEvent('pointerout', editButton))
    editButton.dispatchEvent(pointerEvent('pointerover', copyTrigger))
  })
  expect(highlight.current).toEqual(messageTarget)

  // Wait past ContextMenu.Sub's 120ms close timer
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160))
  })
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1)
  expect(highlight.current).toEqual(messageTarget)

  // Moving from a focused Copy Message inside the submenu to Edit Message
  // still preserves Edit Message's preview after the submenu unmounts
  act(() => {
    editButton.dispatchEvent(pointerEvent('pointerout', copyTrigger))
    copyTrigger.dispatchEvent(pointerEvent('pointerover', editButton))
  })
  expect(highlight.current).toEqual(blockTarget)

  const subMenu = document.querySelectorAll('[role="menu"]')[1]!
  const copyMessageButton = Array.from(subMenu.querySelectorAll('button')).find(
    (btn) => btn.textContent?.trim() === 'Copy Message',
  )!
  act(() => copyMessageButton.focus())
  expect(highlight.current).toEqual(messageTarget)

  act(() => {
    copyTrigger.dispatchEvent(pointerEvent('pointerout', editButton))
    editButton.dispatchEvent(pointerEvent('pointerover', copyTrigger))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 160))
  })
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1)
  expect(highlight.current).toEqual(messageTarget)

  // Leaving Edit Message cleanly reverts to the base block highlight
  act(() => editButton.dispatchEvent(pointerEvent('pointerout')))
  expect(highlight.current).toEqual(blockTarget)
})

test('resolveMessageTarget captures the anchor element and TargetActions previews it on Copy Link', () => {
  const anchor = document.createElement('a')
  anchor.href = 'https://example.test/docs'
  const label = document.createElement('strong')
  label.textContent = 'Docs'
  anchor.appendChild(label)

  const target = resolveMessageTarget(label)
  expect(target).toEqual({
    anchor,
    link: 'https://example.test/docs',
  })

  const previewEvents: boolean[] = []
  const { menu } = openContextMenu(
    <TargetActions
      target={target!}
      onPreviewTarget={(active) => previewEvents.push(active)}
    />,
  )

  const copyLinkBtn = Array.from(menu.querySelectorAll('button')).find(
    (btn) => btn.textContent?.trim() === 'Copy Link',
  )!
  act(() => copyLinkBtn.focus())
  act(() => copyLinkBtn.blur())
  expect(previewEvents).toEqual([true, false])
})

test('MessageHighlightProvider skips provider re-renders on row registration when idle and still tracks active targets', () => {
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame
  const originalResizeObserver = globalThis.ResizeObserver
  const frames: FrameRequestCallback[] = []
  globalThis.requestAnimationFrame = (cb) => {
    frames.push(cb)
    return frames.length
  }
  globalThis.cancelAnimationFrame = () => {}
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  try {
    let siblingRenders = 0
    let setHighlight: ((next: HighlightSelection | null) => void) | null = null
    let setRowIds: ((next: string[]) => void) | null = null

    function SiblingObserver() {
      siblingRenders++
      const ctx = useMessageHighlight()
      setHighlight = (next) => ctx?.setTarget(next)
      return null
    }

    function HighlightRow({ id }: { id: string }) {
      const ref = useMessageHighlightRef(id)
      return (
        <div
          ref={(el) => {
            if (el) {
              el.getBoundingClientRect = () => new DOMRect(10, 20, 100, 30)
            }
            return ref(el)
          }}
        >
          {id}
        </div>
      )
    }

    function Harness() {
      const [ids, setIds] = useState(['m1'])
      const layerRoot = useRef<HTMLDivElement | null>(null)
      setRowIds = setIds
      return (
        <div
          ref={(el) => {
            if (el) el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400)
            layerRoot.current = el
          }}
        >
          <MessageHighlightLayer root={layerRoot} rows={[]} layoutVersion={0} />
          {ids.map((id) => <HighlightRow key={id} id={id} />)}
        </div>
      )
    }

    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    act(() => {
      root?.render(
        <MessageHighlightProvider>
          <SiblingObserver />
          <Harness />
        </MessageHighlightProvider>,
      )
    })
    expect(siblingRenders).toBe(1)

    // Mounting and unmounting virtualized rows while idle must not re-render siblings
    act(() => setRowIds?.(['m1', 'm2', 'm3']))
    act(() => setRowIds?.(['m2']))
    expect(siblingRenders).toBe(1)

    // Activating a highlight for a not-yet-mounted row then mounting it renders the overlay
    act(() => setHighlight?.({ messageId: 'm4', segmentIndex: null, groupIndex: null }))
    expect(siblingRenders).toBe(2)

    act(() => {
      while (frames.length) frames.shift()?.(0)
    })
    expect(container.querySelector('[data-slot="message-highlight"]')).toBeNull()

    act(() => setRowIds?.(['m2', 'm4']))
    // Even with an active highlight, row registration must not re-render provider siblings
    expect(siblingRenders).toBe(2)

    act(() => {
      while (frames.length) frames.shift()?.(0)
    })
    expect(container.querySelector('[data-slot="message-highlight"]')).not.toBeNull()
  } finally {
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancelRaf
    globalThis.ResizeObserver = originalResizeObserver
  }
})
