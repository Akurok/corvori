import { createOptionalContext } from '@/hooks/context'
import type { MessageRow } from '@/lib/chat/rows'
import { cn } from '@/lib/utils'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { type RefObject, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { joinInlineFragments, MessageTextHighlight } from './message-text-highlight'

export type HighlightTarget = {
  messageId: string
  /** The segment holding the block, or null for the whole message. */
  segmentIndex: number | null
  /** The block to highlight, or null to highlight the whole message. */
  groupIndex: number | null
  surface?: 'header' | 'thought' | 'background'
  /** Measure the element's own surface bounds instead of adding outer padding. */
  fit?: 'surface'
}

type MeasuredSelection =
  | HighlightTarget
  | { attachment: HTMLElement }
  | { link: HTMLAnchorElement }
type MultiTargetSelection = { targets: readonly HighlightTarget[] }
type MessageGroupSelection = { messageIds: ReadonlySet<string> }
type TextSelection = { range: Range; dismissOnClick?: true }

type SurfaceSelection =
  | MeasuredSelection
  | MultiTargetSelection
  | MessageGroupSelection
  | { workId: string }

export type HighlightSelection = SurfaceSelection | TextSelection

export type MessageHighlightValue = {
  target: HighlightSelection | null
  setTarget: React.Dispatch<React.SetStateAction<HighlightSelection | null>>
  registerElement: (target: HighlightTarget, element: HTMLElement) => () => void
}

export const [MessageHighlightContext, useMessageHighlight] = createOptionalContext<
  MessageHighlightValue
>()

export type HighlightElements = Map<HTMLElement, HighlightTarget>

const [MessageHighlightElementsContext, useMessageHighlightElements] =
  createOptionalContext<RefObject<HighlightElements>>()

export { useMessageHighlightElements }

const [HighlightRegistryListenersContext, useHighlightRegistryListeners] =
  createOptionalContext<RefObject<Set<() => void>>>()

/** Targets the block a row renders, falling back to the whole message. */
export function highlightTargetForRow(
  messageId: string,
  row: MessageRow | null | undefined,
): HighlightTarget {
  if (row?.kind !== 'group') {
    return {
      messageId: row?.kind === 'work' ? row.messageId : messageId,
      segmentIndex: null,
      groupIndex: null,
    }
  }
  return {
    messageId,
    segmentIndex: row.segmentIndex,
    groupIndex: row.groupIndex,
  }
}

type HighlightTargetInput = HighlightTarget | string

function resolveHighlightTarget(target: HighlightTargetInput): HighlightTarget {
  if (typeof target !== 'string') return target
  return { messageId: target, segmentIndex: null, groupIndex: null }
}

function useResolvedHighlightTarget(targetInput: HighlightTargetInput | null) {
  const resolved = targetInput ? resolveHighlightTarget(targetInput) : null
  const messageId = resolved?.messageId
  const segmentIndex = resolved?.segmentIndex ?? null
  const groupIndex = resolved?.groupIndex ?? null
  const surface = resolved?.surface
  const fit = resolved?.fit
  return useMemo(
    () =>
      messageId === undefined
        ? null
        : { messageId, segmentIndex, groupIndex, surface, fit },
    [messageId, segmentIndex, groupIndex, surface, fit],
  )
}

type RegisteredRef = {
  element: HTMLElement
  target: HighlightTarget
  unregister: () => void
}

/** Registers a single element for a highlight target while active. */
export function useMessageHighlightRef(
  targetInput: HighlightTargetInput | null,
) {
  const registerElement = useMessageHighlight()?.registerElement
  const target = useResolvedHighlightTarget(targetInput)
  const targetRef = useRef(target)
  const elementRef = useRef<HTMLElement | null>(null)
  const registeredRef = useRef<RegisteredRef | null>(null)

  const sync = useCallback(() => {
    const element = elementRef.current
    const current = targetRef.current
    const prev = registeredRef.current
    if (prev && prev.element === element && prev.target === current) return
    prev?.unregister()
    registeredRef.current = null
    if (!element || !current || !registerElement) return
    registeredRef.current = {
      element,
      target: current,
      unregister: registerElement(current, element),
    }
  }, [registerElement])

  useLayoutEffect(() => {
    targetRef.current = target
    sync()
  }, [target, sync])

  useLayoutEffect(
    () => () => {
      registeredRef.current?.unregister()
      registeredRef.current = null
    },
    [],
  )

  return useCallback(
    (element: HTMLElement | null) => {
      elementRef.current = element
      sync()
      if (!element) return
      return () => {
        if (elementRef.current === element) elementRef.current = null
        sync()
      }
    },
    [sync],
  )
}

export function useMessageHighlightMenu(
  targetInput: HighlightTargetInput | MessageGroupSelection | TextSelection,
) {
  const setTarget = useMessageHighlight()?.setTarget
  const target = useMemo(
    () =>
      typeof targetInput === 'string'
        ? resolveHighlightTarget(targetInput)
        : targetInput,
    [targetInput],
  )
  const ownedTarget = useRef<HighlightSelection | null>(null)

  const clearHighlight = useCallback(() => {
    const previous = ownedTarget.current
    if (!previous) return
    ownedTarget.current = null
    setTarget?.((current) => current === previous ? null : current)
  }, [setTarget])
  useEffect(() => clearHighlight, [clearHighlight])

  return useCallback(
    (open: boolean) => {
      if (!open) return clearHighlight()
      ownedTarget.current = target
      setTarget?.(target)
    },
    [clearHighlight, setTarget, target],
  )
}

type HighlightRect = {
  top: number
  left: number
  width: number
  height: number
  borderRadius?: string
  ringInset?: true
}

type HighlightEdges = Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>

export const MESSAGE_HIGHLIGHT_PADDING = 12
const LINK_INLINE_PADDING_X = 4
const LINK_INLINE_PADDING_Y = 2
const LINK_BLOCK_PADDING = 6

function keyForTarget(target: HighlightTarget): string {
  if (target.groupIndex === null) return `${target.messageId}:message`
  const surface = target.surface ? `:${target.surface}` : ''
  return `${target.messageId}:s${target.segmentIndex ?? 0}:${target.groupIndex}${surface}`
}

export function MessageHighlightProvider({
  children,
  sessionId,
}: {
  children: React.ReactNode
  sessionId?: string | null
}) {
  const [trackedSessionId, setTrackedSessionId] = useState(sessionId)
  const [target, setTarget] = useState<HighlightSelection | null>(null)
  const elementsRef = useRef<HighlightElements>(new Map())
  const registryListenersRef = useRef<Set<() => void>>(new Set())

  if (trackedSessionId !== sessionId) {
    setTrackedSessionId(sessionId)
    if (target !== null) setTarget(null)
  }

  const registerElement = useCallback(
    (target: HighlightTarget, element: HTMLElement) => {
      elementsRef.current.set(element, target)
      for (const listener of registryListenersRef.current) listener()

      return () => {
        if (elementsRef.current.get(element) !== target) return
        elementsRef.current.delete(element)
        for (const listener of registryListenersRef.current) listener()
      }
    },
    [],
  )

  useLayoutEffect(() => {
    if (!target || !('range' in target) || !target.dismissOnClick) return
    const clear = () => setTarget((current) => current === target ? null : current)
    window.addEventListener('click', clear, true)
    return () => window.removeEventListener('click', clear, true)
  }, [target])

  useLayoutEffect(() => {
    if (
      !target
      || 'range' in target
      || 'messageIds' in target
      || 'workId' in target
      || 'targets' in target
    ) {
      return
    }

    const dismissOnOutsidePress = (event: PointerEvent) => {
      const hit = event.target
      if (hit instanceof Element && hit.closest('[data-context-menu]')) return
      const bounds = measureSelection(target, elementsRef.current)
      if (bounds.some((rect) => containsPoint(rect, event))) return

      setTarget((current) => (current === target ? null : current))
    }

    window.addEventListener('pointerdown', dismissOnOutsidePress, true)
    return () => window.removeEventListener('pointerdown', dismissOnOutsidePress, true)
  }, [target])

  const value = useMemo(
    () => ({ target, setTarget, registerElement }),
    [target, registerElement],
  )
  return (
    <MessageHighlightContext.Provider value={value}>
      <MessageHighlightElementsContext value={elementsRef}>
        <HighlightRegistryListenersContext value={registryListenersRef}>
          {children}
        </HighlightRegistryListenersContext>
      </MessageHighlightElementsContext>
    </MessageHighlightContext.Provider>
  )
}

type MessageHighlightLayerProps = {
  root: RefObject<HTMLElement | null>
  selectionRanges?: RefObject<HTMLDivElement | null>
  rows: readonly MessageRow[]
  layoutVersion: number
  detachedHeader?: HighlightTarget
}

/** Anchors the overlay to the same scrolling container as the virtual rows. */
export function MessageHighlightLayer(props: MessageHighlightLayerProps) {
  const target = useMessageHighlight()?.target
  const text = target && 'range' in target ? target : null
  const selection = target && !('range' in target) ? target : null
  const rects = useHighlightRects(selection, props)
  return (
    <>
      <MessageHighlightOverlay rects={selection ? rects : []} />
      {text && (
        <MessageTextHighlight
          range={text.range}
          root={props.root}
          layoutVersion={props.layoutVersion}
          replacesNativeSelection={!text.dismissOnClick}
        />
      )}
    </>
  )
}

function useHighlightRects(
  selection: SurfaceSelection | null,
  {
    root,
    rows,
    layoutVersion,
    selectionRanges,
    detachedHeader,
  }: MessageHighlightLayerProps,
) {
  const elementsRef = useMessageHighlightElements()
  const registryListenersRef = useHighlightRegistryListeners()
  const [registryVersion, setRegistryVersion] = useState(0)
  const [rects, setRects] = useState<HighlightRect[]>([])

  useLayoutEffect(() => {
    if (!selection || !registryListenersRef) return
    const listeners = registryListenersRef.current
    const onChange = () => setRegistryVersion((version) => version + 1)
    listeners.add(onChange)
    return () => {
      listeners.delete(onChange)
    }
  }, [registryListenersRef, selection])
  const usesRowRanges = selection
    && ('messageIds' in selection || 'workId' in selection)
  const target = usesRowRanges ? detachedHeader : selection

  const measure = useEffectEvent(() => {
    const container = root.current
    const ranges = selectionRanges?.current?.children
    const useMeasuredTarget = detachedHeader || !ranges?.length
    const measured = useMeasuredTarget && target && elementsRef
      ? measureSelection(target, elementsRef.current)
      : []
    const next = container ? highlightRects(container, ranges, measured) : []
    setRects((current) => (sameRects(current, next) ? current : next))
  })

  useLayoutEffect(() => {
    if (selection) return
    const frame = requestAnimationFrame(() => measure())
    return () => cancelAnimationFrame(frame)
  }, [selection])

  useLayoutEffect(() => {
    if (!selection) return

    const tracked = target && 'attachment' in target
      ? target.attachment
      : target && 'link' in target
      ? target.link
      : target && 'surface' in target && target.surface === 'thought' && elementsRef
      ? getTargetElements(target, elementsRef.current)[0] ?? null
      : null
    function onScroll(event: Event) {
      if (
        event.target instanceof Element
        && event.target.contains(tracked)
      ) {
        measure()
      }
    }

    const observer = new ResizeObserver(() => measure())
    const frame = requestAnimationFrame(() => {
      if (root.current) observer.observe(root.current)
      if (target && elementsRef) {
        for (const element of getSelectionElements(target, elementsRef.current)) {
          observer.observe(element)
        }
      }
    })
    if (tracked) window.addEventListener('scroll', onScroll, true)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      if (tracked) window.removeEventListener('scroll', onScroll, true)
    }
  }, [elementsRef, registryVersion, root, selection, target])

  useLayoutEffect(() => {
    if (!selection) return
    // A virtual row can change its offset without changing its size.
    const frame = requestAnimationFrame(() => measure())
    return () => cancelAnimationFrame(frame)
  }, [
    elementsRef,
    layoutVersion,
    registryVersion,
    root,
    rows,
    selection,
    target,
  ])

  return rects
}

function highlightRects(
  container: HTMLElement,
  ranges: HTMLCollection | undefined,
  measured: readonly HighlightRect[],
) {
  const rects = []
  for (const range of Array.from(ranges ?? [])) {
    const bounds = measureSurface(range)
    if (bounds) rects.push(bounds)
  }
  rects.push(...measured)
  if (!rects.length) return rects
  const origin = container.getBoundingClientRect()
  return rects.map((bounds) => ({
    ...bounds,
    top: bounds.top - origin.top,
    left: bounds.left - origin.left,
  }))
}

function sameRects(current: HighlightRect[], next: HighlightRect[]) {
  return (
    current.length === next.length
    && current.every((rect, i) => sameRect(rect, next[i]!))
  )
}

function sameRect(a: HighlightRect, b: HighlightRect) {
  return (
    a.top === b.top
    && a.left === b.left
    && a.width === b.width
    && a.height === b.height
    && a.borderRadius === b.borderRadius
    && a.ringInset === b.ringInset
  )
}

function getTargetElements(
  target: MeasuredSelection,
  elements: Map<HTMLElement, HighlightTarget>,
): HTMLElement[] {
  if ('attachment' in target) return [target.attachment]
  if ('link' in target) return [target.link]
  if (target.groupIndex === null) {
    const surfaces: HTMLElement[] = []
    const content: HTMLElement[] = []
    for (const [element, registeredTarget] of elements) {
      if (registeredTarget.messageId !== target.messageId) continue
      if (registeredTarget.surface === 'background') surfaces.push(element)
      else if (registeredTarget.surface !== 'thought') content.push(element)
    }
    return surfaces.length ? surfaces : content
  }

  const targetKey = keyForTarget(target)
  return Array.from(elements.entries())
    .filter(
      ([, registeredTarget]) => keyForTarget(registeredTarget) === targetKey,
    )
    .map(([element]) => element)
}

function getSelectionElements(
  selection: MeasuredSelection | MultiTargetSelection,
  elements: Map<HTMLElement, HighlightTarget>,
): HTMLElement[] {
  if (!('targets' in selection)) return getTargetElements(selection, elements)
  return selection.targets.flatMap((target) => getTargetElements(target, elements))
}

function measureSelection(
  selection: MeasuredSelection | MultiTargetSelection,
  elements: Map<HTMLElement, HighlightTarget>,
): HighlightRect[] {
  if ('link' in selection) return measureLink(selection.link)
  if (!('targets' in selection)) {
    const rect = measureTarget(selection, elements)
    return rect ? [rect] : []
  }
  const rects: HighlightRect[] = []
  for (const target of selection.targets) {
    const rect = measureTarget(target, elements)
    if (rect) rects.push(rect)
  }
  return rects
}

function measureTarget(
  target: Exclude<MeasuredSelection, { link: HTMLAnchorElement }>,
  elements: Map<HTMLElement, HighlightTarget>,
): HighlightRect | null {
  if ('attachment' in target) return measureAttachment(target.attachment)

  const matching = getTargetElements(target, elements)
  const surface = matching[0]
  const registered = surface ? elements.get(surface) : undefined
  if (
    surface?.isConnected
    && (registered?.surface === 'background'
      || (target.groupIndex !== null && registered?.fit === 'surface'))
  ) {
    return measureSurface(surface)
  }

  const bounds = measureContentBounds(matching)
  if (!bounds) return null

  const rect = padHighlightBounds(bounds)
  if (target.surface === 'thought') {
    const reader = surface?.closest('[data-slot="reasoning-reader"]')
    if (!reader) return null
    const clip = reader.getBoundingClientRect()
    const top = Math.max(clip.top, rect.top)
    const bottom = Math.min(clip.bottom, rect.top + rect.height)
    return bottom > top ? { ...rect, top, height: bottom - top } : null
  }
  if (target.groupIndex === null || target.surface === 'header') {
    return rect
  }
  if (!surface?.isConnected) return rect

  const centerY = (bounds.top + bounds.bottom) / 2
  const background = measureMessageBackground(
    elements,
    target.messageId,
    centerY,
  )
  if (!background) return rect

  return {
    ...rect,
    left: background.left,
    width: background.width,
    borderRadius: getComputedStyle(surface).borderRadius,
    ringInset: true,
  }
}

function measureSurface(surface: Element): HighlightRect | null {
  const { top, left, width, height } = surface.getBoundingClientRect()
  if (!width || !height) return null
  return {
    top,
    left,
    width,
    height,
    borderRadius: getComputedStyle(surface).borderRadius,
    ringInset: true,
  }
}

/** Finds the background slice containing the selected block. */
function measureMessageBackground(
  elements: HighlightElements,
  messageId: string,
  centerY: number,
) {
  for (const [element, target] of elements) {
    if (!element.isConnected) continue
    if (target.messageId !== messageId || target.surface !== 'background') {
      continue
    }

    const bounds = element.getBoundingClientRect()
    if (bounds.width && bounds.top <= centerY && centerY < bounds.bottom) {
      return bounds
    }
  }
}

function measureContentBounds(matching: HTMLElement[]): HighlightEdges | null {
  const rects = matching
    .filter((element) => element.isConnected)
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0)

  if (!rects.length) return null

  const first = rects[0]
  return rects.slice(1).reduce(
    (acc, rect) => ({
      top: Math.min(acc.top, rect.top),
      left: Math.min(acc.left, rect.left),
      right: Math.max(acc.right, rect.right),
      bottom: Math.max(acc.bottom, rect.bottom),
    }),
    {
      top: first.top,
      left: first.left,
      right: first.right,
      bottom: first.bottom,
    },
  )
}

function measureAttachment(attachment: HTMLElement): HighlightRect | null {
  if (!attachment.isConnected) return null

  const bounds = attachment.getBoundingClientRect()
  // Keep the surface on the visible portion of a horizontally scrolling strip.
  const strip = attachment.closest('[data-slot="file-block"]')
  const clip = strip?.getBoundingClientRect()
  const left = Math.max(bounds.left, clip?.left ?? bounds.left)
  const right = Math.min(bounds.right, clip?.right ?? bounds.right)
  if (right <= left || bounds.height <= 0) return null

  return padHighlightBounds({
    top: bounds.top,
    bottom: bounds.bottom,
    left,
    right,
  })
}

/** Measures an inline link per visual line or a card/image link as one box. */
function measureLink(link: HTMLAnchorElement): HighlightRect[] {
  if (!link.isConnected) return []
  const style = getComputedStyle(link)
  if (style.display !== 'inline' || link.querySelector('img')) {
    const bounds = link.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return []
    const radius = parseFloat(style.borderRadius) || 0
    return [{
      top: bounds.top - LINK_BLOCK_PADDING,
      left: bounds.left - LINK_BLOCK_PADDING,
      width: bounds.width + LINK_BLOCK_PADDING * 2,
      height: bounds.height + LINK_BLOCK_PADDING * 2,
      borderRadius: radius > 0
        ? `${radius + LINK_BLOCK_PADDING}px`
        : 'var(--radius-md)',
    }]
  }

  const fragments = Array.from(link.getClientRects())
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map(({ top, right, bottom, left }) => ({ top, right, bottom, left }))
  if (!fragments.length) return []

  return joinInlineFragments(fragments, LINK_INLINE_PADDING_X * 2).map(
    ({ top, right, bottom, left }) => ({
      top: top - LINK_INLINE_PADDING_Y,
      left: left - LINK_INLINE_PADDING_X,
      width: right - left + LINK_INLINE_PADDING_X * 2,
      height: bottom - top + LINK_INLINE_PADDING_Y * 2,
      borderRadius: 'var(--radius-md)',
    }),
  )
}

function padHighlightBounds({
  top,
  bottom,
  left,
  right,
}: HighlightEdges): HighlightRect {
  return {
    top: top - MESSAGE_HIGHLIGHT_PADDING,
    left: left - MESSAGE_HIGHLIGHT_PADDING,
    width: right - left + MESSAGE_HIGHLIGHT_PADDING * 2,
    height: bottom - top + MESSAGE_HIGHLIGHT_PADDING * 2,
  }
}

function containsPoint(rect: HighlightRect, { clientX, clientY }: MouseEvent) {
  return (
    clientX >= rect.left
    && clientX < rect.left + rect.width
    && clientY >= rect.top
    && clientY < rect.top + rect.height
  )
}

function MessageHighlightOverlay({ rects }: { rects: HighlightRect[] }) {
  const reducedMotion = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {rects.map((rect, index) => (
        <motion.div
          key={index}
          data-slot='message-highlight'
          aria-hidden
          initial={{
            opacity: 0,
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
          animate={{
            opacity: 1,
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
          exit={{ opacity: 0 }}
          style={{ borderRadius: rect.borderRadius }}
          transition={{ duration: reducedMotion ? 0 : 0.12, ease: 'easeOut' }}
          className={cn(
            'chat-message-highlight bg-m3-surface-container/70 ring-m3-outline-variant/40 pointer-events-none absolute z-0 ring-1',
            rect.ringInset && 'ring-inset',
          )}
        />
      ))}
    </AnimatePresence>
  )
}
