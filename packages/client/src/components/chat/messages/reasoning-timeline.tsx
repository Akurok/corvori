import { Button, QuickTooltip } from '@/components/ui'
import { ChevronDownIcon, ChevronUpIcon } from '@/components/ui/icons'
import { cn, formatDuration } from '@/lib/utils'
import { memo, useLayoutEffect, useRef } from 'react'

import { type HeaderThought, thoughtKey } from './header-thoughts'

type TimelineProps = {
  thoughts: readonly HeaderThought[]
  active: number
  jump: (index: number) => void
}

export function ReasoningTimeline({ thoughts, active, jump }: TimelineProps) {
  const rail = useRef<HTMLDivElement>(null)
  const max = thoughts.reduce((n, { part }) => Math.max(n, part.duration ?? 0), 1)

  function navigate(event: React.KeyboardEvent<HTMLDivElement>) {
    const destinations: Record<string, number | undefined> = {
      ArrowLeft: active - 1,
      ArrowRight: active + 1,
      Home: 0,
      End: thoughts.length - 1,
    }
    const next = destinations[event.key]
    if (next === undefined) return
    event.preventDefault()
    event.stopPropagation()
    const bar = rail.current?.querySelectorAll('button')[next]
    if (!bar) return
    jump(next)
    bar.focus({ preventScroll: true })
  }

  // Keep the selected bar visible without scrolling the surrounding transcript.
  useLayoutEffect(() => {
    const track = rail.current
    const bar = track?.querySelector<HTMLElement>('[aria-current]')
    if (!track || !bar) return
    const left = bar.offsetLeft
    const right = left + bar.offsetWidth
    if (left < track.scrollLeft) track.scrollLeft = left
    else if (right > track.scrollLeft + track.clientWidth) {
      track.scrollLeft = right - track.clientWidth
    }
  }, [active, thoughts.length])

  return (
    <div
      data-slot='reasoning-timeline'
      className='border-border flex shrink-0 items-center gap-2 border-b pb-2'
    >
      <div
        ref={rail}
        role='toolbar'
        onKeyDown={navigate}
        aria-label='Jump to thought'
        className='relative grid h-9 min-w-0 flex-1 [scrollbar-width:none] auto-cols-[minmax(1rem,1fr)] grid-flow-col overflow-x-auto overscroll-x-contain pointer-coarse:auto-cols-[minmax(2.25rem,1fr)]'
      >
        {thoughts.map((thought, index) => (
          <ThoughtBar
            key={thoughtKey(thought)}
            duration={thought.part.duration}
            streaming={thought.part.state === 'streaming'}
            excerpt={thought.part.text.slice(0, 101)}
            index={index}
            max={max}
            active={active === index}
            jump={jump}
          />
        ))}
      </div>
      <div className='text-muted-foreground flex shrink-0 items-center gap-1 text-xs tabular-nums'>
        <Button
          variant='stealth'
          size='icon-sm'
          aria-label='Previous thought'
          disabled={!active}
          onClick={() => jump(active - 1)}
        >
          <ChevronUpIcon />
        </Button>
        <span>{active + 1} / {thoughts.length}</span>
        <Button
          variant='stealth'
          size='icon-sm'
          aria-label='Next thought'
          disabled={active >= thoughts.length - 1}
          onClick={() => jump(active + 1)}
        >
          <ChevronDownIcon />
        </Button>
      </div>
    </div>
  )
}

type BarProps = Pick<TimelineProps, 'jump'> & {
  duration?: number
  streaming: boolean
  excerpt: string
  index: number
  max: number
  active: boolean
}

const ThoughtBar = memo(function ThoughtBar({
  duration,
  streaming,
  excerpt,
  index,
  max,
  active,
  jump,
}: BarProps) {
  const time = streaming
    ? 'Thinking…'
    : duration
    ? formatDuration(duration)
    : ''
  const label = [`Thought ${index + 1}`, time].filter(Boolean).join(' · ')
  const preview = excerpt.slice(0, 100).trim()
  return (
    <QuickTooltip
      text={`${label} · ${preview}${excerpt.length > 100 ? '…' : ''}`}
      className='max-w-72 wrap-anywhere'
    >
      <Button
        variant='stealth'
        size={null}
        aria-label={label}
        aria-current={active || undefined}
        tabIndex={active ? 0 : -1}
        onClick={() => jump(index)}
      >
        <span
          aria-hidden
          className={cn('mb-1 w-1/2 max-w-7 self-end rounded-xs',
            active ? 'bg-primary' : 'bg-muted-foreground/50',
            streaming && 'motion-safe:animate-pulse')}
          style={{ height: 5 + 23 * Math.max(0, duration ?? 0) / max }}
        />
      </Button>
    </QuickTooltip>
  )
})
