import { Toggle, togglePressInset } from '@/components/ui/toggle'
import { cn } from '@/lib/utils'
import { ToggleGroup as ToggleGroupPrimitive } from '@base-ui/react/toggle-group'
import { Children, Fragment, useLayoutEffect, useRef, useState } from 'react'

function ToggleGroupRoot({
  className,
  children,
  wrap = false,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive> & { wrap?: boolean }) {
  return (
    <ToggleGroupPrimitive
      data-slot='toggle-group'
      className={cn(wrap ? 'w-full' : 'flex w-fit max-w-full items-center gap-1',
        className)}
      {...props}
    >
      {wrap ? <WrappedItems>{children}</WrappedItems> : children}
    </ToggleGroupPrimitive>
  )
}

function WrappedItems({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [breaks, setBreaks] = useState<number[]>([])

  useLayoutEffect(() => {
    const row = ref.current
    if (!row) return
    const labels = Array.from(row.querySelectorAll<HTMLElement>('[data-toggle-content]'))
    const update = () => {
      const next = getRowBreaks(row, labels)
      setBreaks((previous) =>
        previous.length === next.length && previous.every((index, i) => index === next[i])
          ? previous
          : next
      )
    }
    const observer = new ResizeObserver(update)
    observer.observe(row)
    for (const label of labels) observer.observe(label)
    update()
    return () => observer.disconnect()
  }, [children])

  return (
    <div className='flex min-w-0 flex-wrap items-center gap-1' ref={ref}>
      {Children.map(children, (child, index) => (
        <Fragment>
          {breaks.includes(index) && (
            <span aria-hidden className='-mt-1 h-0 shrink-0 basis-full' />
          )}
          {child}
        </Fragment>
      ))}
    </div>
  )
}

/** Pack resting widths while leaving room for a press to expand on each row. */
function getRowBreaks(row: HTMLElement, labels: HTMLElement[]) {
  const styles = getComputedStyle(row)
  const pressWidth = 2 * (togglePressInset + 1) // Include the spring's overshoot.
  const width = Number.parseFloat(styles.width) - pressWidth
  const gap = Number.parseFloat(styles.columnGap)
  const breaks: number[] = []
  let used = 0

  labels.forEach((label, index) => {
    const padding = Number(label.parentElement?.dataset.togglePadding)
    const item = Number.parseFloat(getComputedStyle(label).width) + 2 * padding
    if (used > 0 && used + gap + item > width) {
      breaks.push(index)
      used = 0
    }
    used += (used > 0 ? gap : 0) + item
  })

  return breaks
}

function ToggleGroupItem({
  className,
  ...props
}: React.ComponentProps<typeof Toggle>) {
  return (
    <Toggle
      data-slot='toggle-group-item'
      className={cn('focus:z-10 focus-visible:z-10', className)}
      {...props}
    />
  )
}

export const ToggleGroup = Object.assign(ToggleGroupRoot, {
  Item: ToggleGroupItem,
})
