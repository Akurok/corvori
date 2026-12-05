import type { CaretPoint } from '@/lib/caret-from-point'

// dprint-ignore
import {
  componentPointAtPointer,
  editableOrMenu,
  messagePointAtPointer,
  readOnlyMessageSurface,
  textPointAtPointer,
} from './transcript-selection-points'

const nativeDragTarget = 'a[href], audio, video, [draggable="true"]'
const clickTolerance = 4
const selectingAttribute = 'data-transcript-selecting'

type Press = {
  x: number
  y: number
  pointerId: number
  moved: boolean
  released?: boolean
  dismiss: boolean
  canExtendSelection: boolean
  nativeAnchor?: CaretPoint
  componentAnchor?: CaretPoint
  readInitialRange?: boolean
  initialRange?: Range
}

function hasMessageSelection(root: HTMLElement): boolean {
  const selection = root.ownerDocument.getSelection()
  return Boolean(
    selection && !selection.isCollapsed
      && root.contains(selection.anchorNode)
      && (readOnlyMessageSurface(root, selection.anchorNode)
        || readOnlyMessageSurface(root, selection.focusNode)),
  )
}

function selectionEndpoints(selection: Selection) {
  return [
    selection.anchorNode,
    selection.anchorOffset,
    selection.focusNode,
    selection.focusOffset,
  ]
}

function currentOffset({ node, offset }: CaretPoint) {
  const length = node instanceof CharacterData
    ? node.length
    : node.childNodes.length
  return Math.min(offset, length)
}

function selectBetween(
  selection: Selection,
  anchor: CaretPoint,
  focus: CaretPoint,
) {
  selection.setBaseAndExtent(
    anchor.node,
    currentOffset(anchor),
    focus.node,
    currentOffset(focus),
  )
}

function selectionCorrection(
  root: HTMLElement,
  focus: CaretPoint,
  start: Press,
) {
  let anchor = start.componentAnchor ?? start.nativeAnchor
  let applied: ReturnType<typeof selectionEndpoints> | undefined
  return () => {
    const selection = root.ownerDocument.getSelection()
    if (!selection || !root.contains(focus.node)) return

    // Ignore the selectionchange fired by our own update.
    const current = selectionEndpoints(selection)
    if (applied?.every((point, index) => point === current[index])) return

    const range = start.initialRange
    if (range && root.contains(range.commonAncestorContainer)) {
      extendInitialRange(selection, range, focus)
    } else {
      const node = selection.anchorNode
      if (!anchor && node && readOnlyMessageSurface(root, node)) {
        anchor = { node, offset: selection.anchorOffset }
      }
      if (!anchor || !root.contains(anchor.node)) return
      selectBetween(selection, anchor, focus)
    }
    applied = selectionEndpoints(selection)
  }
}

function extendInitialRange(
  selection: Selection,
  range: Range,
  focus: CaretPoint,
) {
  const side = range.comparePoint(focus.node, currentOffset(focus))
  const start = { node: range.startContainer, offset: range.startOffset }
  const end = { node: range.endContainer, offset: range.endOffset }
  selectBetween(selection, side < 0 ? end : start, side === 0 ? end : focus)
}

function initialClickRange(root: HTMLElement, anchor?: CaretPoint) {
  const selection = root.ownerDocument.getSelection()
  if (!anchor || !selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const surface = readOnlyMessageSurface(root, anchor.node)
  const sameSurface = surface?.contains(range.commonAncestorContainer)
  if (sameSurface && range.isPointInRange(anchor.node, currentOffset(anchor))) {
    return range.cloneRange()
  }
}

/** Handles blank clicks and non-text components alongside native selection. */
export function trackTranscriptSelection(root: HTMLElement) {
  const document = root.ownerDocument
  const listeners = new AbortController()
  const options = { capture: true, signal: listeners.signal }
  let press: Press | undefined
  let correctFocus: (() => void) | undefined
  let frame: number | undefined

  function clearCorrection() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    correctFocus = undefined
  }

  function resetPress() {
    root.removeAttribute(selectingAttribute)
    clearCorrection()
    press = undefined
  }

  function onDown(event: PointerEvent) {
    if (!event.isPrimary) return
    resetPress()
    if (event.pointerType !== 'mouse' || event.button !== 0) return
    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return
    const target = event.target
    if (!(target instanceof Element) || target.closest(editableOrMenu)) return
    const canExtendSelection = root.contains(target)
      && !target.closest(nativeDragTarget)
    const inText = !!readOnlyMessageSurface(root, target)
    const componentAnchor = canExtendSelection
      ? componentPointAtPointer(root, event)
      : undefined
    const nativeAnchor = canExtendSelection && !componentAnchor
      ? textPointAtPointer(root, event)
      : undefined
    press = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      moved: false,
      dismiss: (!inText || !!componentAnchor) && hasMessageSelection(root),
      canExtendSelection,
      nativeAnchor,
      componentAnchor,
    }
  }

  function onMove(event: PointerEvent) {
    if (press?.pointerId !== event.pointerId || press.released) return
    clearCorrection()
    // At the first move the browser has selected the word or paragraph.
    if (press.readInitialRange) {
      press.readInitialRange = false
      press.initialRange = initialClickRange(root, press.nativeAnchor)
    }
    if (!press.moved && movedPastTolerance(event, press)) {
      press.moved = true
      if (press.canExtendSelection && event.buttons === 1) {
        const start = press
        // Keep hit areas stable through the browser's first selection update.
        requestAnimationFrame(() => {
          if (press === start && !start.released) {
            root.setAttribute(selectingAttribute, '')
          }
        })
      }
    }
    if (!press.moved || !press.canExtendSelection || event.buttons !== 1) return
    const focus = press.componentAnchor
      ? messagePointAtPointer(root, event)
      : componentPointAtPointer(root, event)
    if (!focus) return

    // Native selection can replace the range after pointermove or painting.
    correctFocus = selectionCorrection(root, focus, press)
    if (press.componentAnchor) correctFocus()
    frame = requestAnimationFrame(() => {
      frame = undefined
      correctFocus?.()
    })
  }

  function onClick(event: MouseEvent) {
    const start = press
    press = undefined
    if (!start || event.detail === 0 || event.button !== 0) return
    const dragged = start.moved || movedPastTolerance(event, start)
    if (dragged && start.componentAnchor) {
      // Releasing over the same component can dispatch a click after a drag.
      event.preventDefault()
      event.stopPropagation()
    } else if (!dragged && start.dismiss && hasMessageSelection(root)) {
      document.getSelection()?.removeAllRanges()
    }
  }

  function preventNativeDrag(event: Event) {
    // Keep the browser from anchoring elsewhere or dragging the range we create.
    if (press?.componentAnchor && !press.released) event.preventDefault()
  }

  document.addEventListener('pointerdown', onDown, options)
  document.addEventListener('mousedown', (event) => {
    if (press?.nativeAnchor && event.detail > 1) press.readInitialRange = true
  }, options)
  document.addEventListener('pointermove', onMove, {
    ...options,
    passive: true,
  })
  document.addEventListener('selectionchange', () => correctFocus?.(), options)
  document.addEventListener('selectstart', preventNativeDrag, options)
  document.addEventListener('dragstart', preventNativeDrag, options)
  document.addEventListener('pointerup', (event) => {
    if (press?.pointerId !== event.pointerId) return
    press.released = true
    root.removeAttribute(selectingAttribute)
    if (!correctFocus) return
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      correctFocus?.()
      clearCorrection()
    })
  }, options)
  document.addEventListener('pointercancel', resetPress, options)
  document.addEventListener('click', onClick, options)
  return () => {
    resetPress()
    listeners.abort()
  }
}

function movedPastTolerance(event: MouseEvent, start: Press) {
  return Math.hypot(event.clientX - start.x, event.clientY - start.y)
    > clickTolerance
}
