import { cn } from '@/lib/utils'
import { Tabs } from '@base-ui/react/tabs'
import { type MouseEvent, type PointerEvent, useCallback, useLayoutEffect, useRef } from 'react'

const DRAG_THRESHOLD = 4

type SegmentBounds = {
  tab: HTMLButtonElement
  left: number
  right: number
  center: number
}

type SwitchDrag = {
  pointerId: number
  startX: number
  startY: number
  startCenter: number
  scale: number
  segments: SegmentBounds[]
  activeTab: HTMLButtonElement
  dragging: boolean
}

function getSegmentBounds(list: HTMLElement): SegmentBounds[] {
  return Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'), (tab) => ({
    tab,
    left: tab.offsetLeft,
    right: list.clientWidth - tab.offsetLeft - tab.offsetWidth,
    center: tab.offsetLeft + tab.offsetWidth / 2,
  })).sort((a, b) => a.center - b.center)
}

function moveIndicator(list: HTMLElement, segments: SegmentBounds[], center: number) {
  const index = segments.findIndex((segment) => segment.center >= center)
  const end = segments[index] ?? segments[segments.length - 1]
  const start = segments[index - 1] ?? end
  const progress = start === end
    ? 0
    : (center - start.center) / (end.center - start.center)
  list.style.setProperty('--drag-left',
    `${start.left + (end.left - start.left) * progress}px`)
  list.style.setProperty('--drag-right',
    `${start.right + (end.right - start.right) * progress}px`)
  return progress > 0.5 ? end.tab : start.tab
}

function useSegmentedSwitchDrag(
  onSelect: (value: string | undefined) => void,
  disabled: boolean,
) {
  const indicator = useRef<HTMLSpanElement>(null)
  const gesture = useRef<SwitchDrag | null>(null)
  const suppressClick = useRef(false)

  function updateDrag(event: PointerEvent<HTMLElement>, drag: SwitchDrag) {
    const center = drag.startCenter + (event.clientX - drag.startX) / drag.scale
    const nearest = moveIndicator(event.currentTarget, drag.segments, center)
    if (nearest !== drag.activeTab) {
      drag.activeTab = nearest
      onSelect(nearest.dataset.segmentValue)
    }
    return nearest
  }

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (disabled || !event.isPrimary || event.button !== 0 || gesture.current) return
    suppressClick.current = false
    const list = event.currentTarget
    const selected = list.querySelector<HTMLButtonElement>(
      '[role="tab"][aria-selected="true"]',
    )
    if (!(event.target instanceof Node) || !selected?.contains(event.target)) return

    const segments = getSegmentBounds(list)
    const marker = indicator.current?.getBoundingClientRect()
    const bounds = list.getBoundingClientRect()
    const scale = bounds.width / list.offsetWidth
    if (segments.length < 2 || !marker || !scale) return

    gesture.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startCenter: (marker.left + marker.width / 2 - bounds.left) / scale
        - list.clientLeft,
      scale,
      segments,
      activeTab: selected,
      dragging: false,
    }
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    const list = event.currentTarget
    if (!drag.dragging) {
      if (Math.abs(dx) < DRAG_THRESHOLD || Math.abs(dx) <= Math.abs(dy)) return
      drag.dragging = true
      suppressClick.current = true
      list.setPointerCapture(event.pointerId)
      list.setAttribute('data-dragging', '')
    }
    updateDrag(event, drag)
  }

  const clearDrag = useCallback((list: HTMLElement) => {
    gesture.current = null
    list.removeAttribute('data-dragging')
    list.style.removeProperty('--drag-left')
    list.style.removeProperty('--drag-right')
  }, [])

  useLayoutEffect(() => {
    const list = indicator.current?.parentElement
    const drag = gesture.current
    if (!disabled || !list || !drag) return
    clearDrag(list)
    if (list.hasPointerCapture(drag.pointerId)) list.releasePointerCapture(drag.pointerId)
  }, [clearDrag, disabled])

  function onPointerUp(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const nearest = drag.dragging && !disabled ? updateDrag(event, drag) : undefined
    clearDrag(event.currentTarget)
    nearest?.focus({ preventScroll: true })
  }

  function onPointerCancel(event: PointerEvent<HTMLElement>) {
    if (gesture.current?.pointerId === event.pointerId) clearDrag(event.currentTarget)
  }

  const handlers = {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (!gesture.current?.dragging) onPointerCancel(event)
    },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (event.target === event.currentTarget) onPointerCancel(event)
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!suppressClick.current || event.detail === 0) return
      suppressClick.current = false
      event.preventDefault()
      event.stopPropagation()
    },
  }

  return { indicator, handlers }
}

type SegmentedSwitchProps<Value extends string> = {
  value: Value
  options: readonly { value: Value; label: string }[]
  onChange: (value: Value) => void
  'aria-label': string
  'data-slot'?: string
  className?: string
  disabled?: boolean
}

export function SegmentedSwitch<Value extends string>({
  value,
  options,
  onChange,
  'aria-label': label,
  'data-slot': slot = 'segmented-switch',
  className,
  disabled = false,
}: SegmentedSwitchProps<Value>) {
  function select(next: unknown) {
    if (disabled) return
    const option = options.find((option) => option.value === next)
    if (option) onChange(option.value)
  }

  const { indicator, handlers } = useSegmentedSwitchDrag(select, disabled)
  return (
    <Tabs.Root
      value={value}
      onValueChange={select}
      className={cn('shrink-0', className)}
    >
      <Tabs.List
        aria-label={label}
        aria-disabled={disabled || undefined}
        data-slot={slot}
        className='group/segmented-switch bg-m3-surface-container border-border relative inline-flex touch-pan-y items-center rounded-lg border p-0.5 text-xs select-none aria-disabled:opacity-50'
        {...handlers}
      >
        <Tabs.Indicator
          ref={indicator}
          className='bg-m3-surface-container-highest pointer-events-none absolute rounded-md shadow-xs transition-[left,right] duration-150 ease-out group-data-dragging/segmented-switch:transition-none motion-reduce:transition-none'
          style={{
            left: 'var(--drag-left, var(--active-tab-left))',
            right: 'var(--drag-right, var(--active-tab-right))',
            top: 'var(--active-tab-top)',
            bottom: 'var(--active-tab-bottom)',
          }}
        />
        {options.map((option) => (
          <Tabs.Tab
            key={option.value}
            data-segment-value={option.value}
            disabled={disabled}
            value={option.value}
            className='text-muted-foreground not-data-disabled:hover:text-foreground data-active:text-foreground focus-visible:ring-ring relative z-10 cursor-pointer rounded-md px-2 py-0.5 leading-4 font-medium transition-colors outline-none group-data-dragging/segmented-switch:cursor-grabbing focus-visible:ring-1 data-active:cursor-grab data-disabled:cursor-default'
          >
            {option.label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs.Root>
  )
}
