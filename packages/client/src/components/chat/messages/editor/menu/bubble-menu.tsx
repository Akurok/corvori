import { PencilIcon } from '@/components/ui/icons'
import { useOpenScriptManager } from '@/hooks/chat/script-manager'
import { isTouchDevice } from '@/lib/utils'
import { MAX_REWORD_SELECTION_CHARS } from '@cv/core/reword'
import type { Editor } from '@tiptap/react'
import { AnimatePresence } from 'motion/react'
import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DraftReword, RewordButton } from '../../reword/bubble'

import { useMessage } from '../../message-context'
import { applyScript } from '../apply-script'
import { useMessageEdit } from '../message-edit-context'
import { MenuButton } from './menu-button'
import { ScriptToolbarContent } from './script-toolbar'
import { SelectionBubble } from './selection-bubble'

type SelectionState = {
  text: string
  occurrenceIndex: number
  rect: DOMRect
}

const SELECTION_DEBOUNCE_MS = 100
const TOUCH_SELECTION_DEBOUNCE_MS = 200
const TOUCH_SELECTION_DELAY_MS = 200

export function BubbleMenu({
  children,
  editor,
  onReword,
  extraActions,
  disabled = false,
}: {
  children: React.ReactNode
  editor?: Editor
  onReword?: (editor: Editor) => void
  extraActions?: React.ReactNode
  disabled?: boolean
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const bubbleMenuRef = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const scriptsPopoverOpenRef = useRef(false)
  const restorePointerEventsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [menuInteractive, setMenuInteractive] = useState(true)
  const [menuVisible, setMenuVisible] = useState(true)
  const draftReword = useContext(DraftReword)
  const rewrite = onReword ?? draftReword
  const editCtx = useMessageEdit()
  const msgCtx = useMessage()
  const openScriptManager = useOpenScriptManager()

  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout>

    function setMenuPointerEvents(enabled: boolean) {
      setMenuInteractive(enabled)
    }

    function restoreMenuPointerEvents(delay = 0) {
      if (restorePointerEventsTimerRef.current) {
        clearTimeout(restorePointerEventsTimerRef.current)
      }

      if (delay === 0) {
        setMenuPointerEvents(true)
        return
      }

      restorePointerEventsTimerRef.current = setTimeout(() => {
        setMenuPointerEvents(true)
      }, delay)
    }

    function suspendMenuPointerEvents() {
      setMenuPointerEvents(false)
      restoreMenuPointerEvents(TOUCH_SELECTION_DELAY_MS)
    }

    function onSelectionChange() {
      if (scriptsPopoverOpenRef.current) return

      clearTimeout(debounceTimer)

      const isTouch = isTouchDevice()
      setMenuPointerEvents(false)
      if (isTouch) setMenuVisible(false)

      debounceTimer = setTimeout(
        () => {
          restoreMenuPointerEvents()

          const sel = window.getSelection()
          const container = containerRef.current
          if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !container) {
            setSelection(null)
            setMenuVisible(false)
            return
          }

          const range = sel.getRangeAt(0)
          if (!container.contains(range.startContainer)) {
            setSelection(null)
            setMenuVisible(false)
            return
          }

          const clamped = clampRangeToContainer(range, container)
          const text = clamped.toString().trim()
          if (!text) {
            setSelection(null)
            setMenuVisible(false)
            return
          }

          const rect = selectionRect(clamped)
          if (!rect || rect.bottom < 0 || rect.top > window.innerHeight) {
            setSelection(null)
            setMenuVisible(false)
            return
          }

          // A live editor already owns the range. Only a viewer needs text matching.
          if (editor) {
            setSelection({ text, rect, occurrenceIndex: 0 })
            setMenuVisible(true)
            return
          }
          const normalize = (s: string) =>
            s
              .replace(/\s+/g, '')
              .replace(/[\u2018\u2019]/g, "'")
              .replace(/[\u201C\u201D]/g, '"')

          const strippedText = normalize(text)
          const beforeRange = document.createRange()
          beforeRange.selectNodeContents(container)
          beforeRange.setEnd(clamped.startContainer, clamped.startOffset)

          const strippedCharsBefore = normalize(beforeRange.toString()).length
          const strippedContainerText = normalize(container.textContent ?? '')

          let occurrenceIndex = 0
          let searchPos = 0

          while (searchPos < strippedCharsBefore) {
            const idx = strippedContainerText.indexOf(strippedText, searchPos)
            if (idx === -1 || idx >= strippedCharsBefore) break
            occurrenceIndex++
            searchPos = idx + strippedText.length
          }

          setSelection({ text, occurrenceIndex, rect })
          setMenuVisible(true)
        },
        isTouch ? TOUCH_SELECTION_DEBOUNCE_MS : SELECTION_DEBOUNCE_MS,
      )
    }

    function onTouchStart(event: TouchEvent) {
      if (scriptsPopoverOpenRef.current) return
      if (bubbleMenuRef.current?.contains(event.target as Node)) return
      if (isTouchDevice()) setMenuVisible(false)
      suspendMenuPointerEvents()
    }

    function onScroll(event: Event) {
      // Scrolling inside the menu itself must not dismiss the selection
      if (bubbleMenuRef.current?.contains(event.target as Node)) return
      const target = event.target
      const container = containerRef.current
      if (
        target instanceof Element && container
        && !target.contains(container) && !container.contains(target)
      ) return
      // An editor can scroll the range into view before selectionchange settles.
      if (!editor) clearTimeout(debounceTimer)
      if (!scriptsPopoverOpenRef.current) setSelection(null)
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || scriptsPopoverOpenRef.current) return
      clearTimeout(debounceTimer)
      setSelection(null)
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('touchstart', onTouchStart, {
      passive: true,
      capture: true,
    })
    window.addEventListener('scroll', onScroll, {
      passive: true,
      capture: true,
    })

    return () => {
      clearTimeout(debounceTimer)
      if (restorePointerEventsTimerRef.current) {
        clearTimeout(restorePointerEventsTimerRef.current)
      }
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('touchstart', onTouchStart, {
        capture: true,
      })
      window.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [editor])

  function handleEdit(onEditorReady?: (editor: Editor) => void) {
    if (!selection || !editCtx || !msgCtx) return
    editCtx.startEditing(msgCtx.id, msgCtx.content, {
      selectedText: selection.text,
      occurrenceIndex: selection.occurrenceIndex,
      viewportTop: selection.rect.top,
      onEditorReady,
    })
    setSelection(null)
  }

  function handleManageScripts() {
    // Drop the underlying selection to avoid overlaps on mobile
    window.getSelection()?.removeAllRanges()
    setSelection(null)
    openScriptManager()
  }

  const onScript = editor
    ? (code: string) => applyScript(editor, code)
    : (code: string) => handleEdit((e) => applyScript(e, code))

  const onEditorAction: (action: (e: Editor) => void) => void = editor
    ? (action) => action(editor)
    : handleEdit

  const actions: React.ReactNode[] = extraActions ? [extraActions] : []
  if (!editor) {
    actions.push(
      <MenuButton
        key='edit'
        tooltip='Edit'
        onMouseDown={(e) => {
          e.preventDefault()
          handleEdit()
        }}
      >
        <PencilIcon />
      </MenuButton>,
    )
  }
  return (
    <div data-slot='bubble-menu-wrapper' ref={containerRef}>
      {children}
      {typeof document !== 'undefined'
        && createPortal(
          <AnimatePresence>
            {!disabled && selection && menuVisible && (
              <SelectionBubble
                ref={bubbleMenuRef}
                key='viewer-bubble'
                rect={selection.rect}
                interactive={menuInteractive}
              >
                <ScriptToolbarContent
                  preventMouseDefault
                  popoverSide={isTouchDevice() ? 'bottom' : 'top'}
                  leading={editor && rewrite
                      && selection.text.length <= MAX_REWORD_SELECTION_CHARS
                    ? <RewordButton onClick={() => rewrite(editor)} />
                    : undefined}
                  onScript={onScript}
                  onAction={onEditorAction}
                  onScriptsPopoverOpenChange={(open) => {
                    scriptsPopoverOpenRef.current = open
                  }}
                  onManageScripts={handleManageScripts}
                  actions={actions}
                />
              </SelectionBubble>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  )
}

function selectionRect(range: Range): DOMRect | null {
  const rect = range.getBoundingClientRect()
  if (rect.width > 0 || rect.height > 0) return rect
  const rects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 || r.height > 0,
  )
  if (rects.length === 0) return null
  const top = Math.min(...rects.map((r) => r.top))
  const bottom = Math.max(...rects.map((r) => r.bottom))
  const left = Math.min(...rects.map((r) => r.left))
  const right = Math.max(...rects.map((r) => r.right))
  return new DOMRect(left, top, right - left, bottom - top)
}

function clampRangeToContainer(range: Range, container: HTMLElement): Range {
  const containerRange = document.createRange()
  containerRange.selectNodeContents(container)
  const clamped = range.cloneRange()
  if (clamped.compareBoundaryPoints(Range.END_TO_END, containerRange) > 0) {
    clamped.setEnd(containerRange.endContainer, containerRange.endOffset)
  }
  return clamped
}
