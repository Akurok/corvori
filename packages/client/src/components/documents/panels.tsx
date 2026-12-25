import { useAccountId } from '@/hooks/account-scope'
import { useCallback, useRef, useState } from 'react'

type Side = 'left' | 'right'
type Panel = 'pages' | 'agent'
const defaults = { pages: true, agent: true, left: 260, right: 398 }
const minimum = { left: 204, right: 310 }
const editorWidth = 350
const maximum = 560

function readPanels(key: string): typeof defaults {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(key) ?? '{}') }
  } catch {
    return defaults
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max))
}

/** Reserve space for writing even when the main navigation is pinned. */
function panelSizes(width: number, panels: typeof defaults, editing: boolean) {
  const available = width - editorWidth
  const chat = editing && panels.agent
  const leftLimit = Math.min(maximum, available - (chat ? minimum.right : 0))
  const left = clamp(panels.left, minimum.left, leftLimit)
  const rightLimit = Math.min(maximum, available - (panels.pages ? left : 0))
  const right = clamp(panels.right, minimum.right, rightLimit)
  return {
    left: { value: left, max: Math.min(maximum, available - (chat ? right : 0)) },
    right: { value: right, max: rightLimit },
  }
}

export function usePanels(editing: boolean) {
  const key = 'documents-panels:' + useAccountId()
  const [panels, set] = useState(() => readPanels(key))
  const [drawer, open] = useState<Panel>()
  const [measured, setWidth] = useState<number>()
  const width = measured ?? window.innerWidth
  const measure = useCallback((element: HTMLDivElement) => {
    const update = () => setWidth(element.clientWidth)
    const observer = new ResizeObserver(update)
    update()
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const compact = width < 900
  const sizes = panelSizes(width, panels, editing)

  // A notification can target the current page with its agent panel closed.
  const revealAgent = useCallback(() => {
    if (compact) open('agent')
    else set(prev => prev.agent ? prev : { ...prev, agent: true })
  }, [compact])

  function update(patch: Partial<typeof panels>) {
    const next = { ...panels, ...patch }
    set(next)
    localStorage.setItem(key, JSON.stringify(next))
  }

  function toggle(side: Panel) {
    if (compact) open(drawer === side ? undefined : side)
    else update({ [side]: !panels[side] })
  }

  function resize(side: Side) {
    if (compact) return null
    return (
      <Divider side={side} {...sizes[side]} change={value => update({ [side]: value })} />
    )
  }

  const visible = (side: Panel) => compact ? drawer === side : panels[side]
  return {
    measure,
    sizes,
    compact,
    visible,
    drawer,
    open,
    toggle,
    resize,
    revealAgent: measured === undefined ? undefined : revealAgent,
  }
}

type DividerProps = {
  side: Side
  value: number
  max: number
  change: (width: number) => void
}

function Divider({ side, value, max, change }: DividerProps) {
  const start = useRef<{ x: number; width: number } | null>(null)
  const direction = side === 'left' ? 1 : -1
  const min = minimum[side]
  const adjust = (width: number) => change(clamp(Math.round(width), min, max))
  return (
    <div
      role='separator'
      aria-orientation='vertical'
      aria-label={'Resize ' + side}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={value + ' pixels'}
      tabIndex={0}
      className={'doc-handle ' + side}
      onKeyDown={event => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
        event.preventDefault()
        adjust(value + direction * (event.key === 'ArrowRight' ? 12 : -12))
      }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { x: event.clientX, width: value }
      }}
      onPointerMove={event => {
        if (!start.current || !event.currentTarget.hasPointerCapture(event.pointerId)) {
          return
        }
        const { x, width } = start.current
        adjust(width + direction * (event.clientX - x))
      }}
      onLostPointerCapture={() => {
        start.current = null
      }}
    />
  )
}
