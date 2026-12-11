import { createUsableContext } from '@/hooks/context'
import { cn } from '@/lib/utils'
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { useRender } from '@base-ui/react/use-render'
import { type AnimationDefinition, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

import type { ButtonProps } from './button'
import { Button } from './button'
import { RippleButton } from './ripple-button'

const PANEL_OFFSET = 20

type Direction = 'left' | 'right'

type Variant = 'gap' | 'hug' | 'pill'

interface TabsContextValue {
  currentValue: string | null
  previousValue: string | null
  direction: Direction | null
  isInitial: boolean
  tabOrder: string[]
  variant: Variant
  registerTab: (value: string) => void
}

const [TabsContext, useTabsContext] =
  createUsableContext<TabsContextValue>('Tabs')

function TabsRoot({
  className,
  orientation = 'horizontal',
  variant = 'gap',
  children,
  value,
  onValueChange,
  ...props
}: TabsPrimitive.Root.Props & { variant?: Variant }) {
  const [tabOrder, setTabOrder] = useState<string[]>([])
  const [previousValue, setPreviousValue] = useState<string | null>(
    value ?? null,
  )
  const [isInitial, setIsInitial] = useState(value === undefined)

  const registerTab = (tabValue: string) => {
    if (!tabOrder.includes(tabValue)) {
      setTabOrder((prev) => [...prev, tabValue])
    }
  }

  const currentIndex = tabOrder.indexOf(value ?? '')
  const previousIndex = tabOrder.indexOf(previousValue ?? '')

  const direction: Direction | null =
    previousIndex === -1 ||
    currentIndex === -1 ||
    previousIndex === currentIndex
      ? null
      : previousIndex > currentIndex
        ? 'left'
        : 'right'

  const handleValueChange = (
    newValue: string,
    eventDetails: TabsPrimitive.Root.ChangeEventDetails,
  ) => {
    setPreviousValue(value ?? null)
    setIsInitial(false)
    onValueChange?.(newValue, eventDetails)
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      setPreviousValue(value ?? null)
      setIsInitial(false)
    }, 50)
    return () => clearTimeout(timer)
  }, [value])

  return (
    <TabsContext.Provider
      value={{
        currentValue: value ?? null,
        previousValue,
        direction: isInitial ? null : direction,
        isInitial,
        tabOrder,
        variant,
        registerTab,
      }}
    >
      <TabsPrimitive.Root
        data-slot="tabs"
        data-orientation={orientation}
        className={cn(
          variant === 'pill'
            ? 'flex w-full flex-col items-center gap-4'
            : cn(
                'group/tabs flex data-horizontal:flex-col',
                variant === 'hug' ? 'gap-0' : 'gap-2',
              ),
          className,
        )}
        value={value}
        onValueChange={handleValueChange}
        {...props}
      >
        {children}
      </TabsPrimitive.Root>
    </TabsContext.Provider>
  )
}

function TabsList({ className, children, ...props }: TabsPrimitive.List.Props) {
  const { variant } = useTabsContext()

  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        'text-muted-foreground relative inline-flex items-center justify-center gap-1',
        variant === 'pill'
          ? 'bg-muted size-fit rounded-full p-2'
          : cn(
              'border-input group/tabs-list w-full rounded-none border-b group-data-horizontal/tabs:h-12 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col',
              variant === 'hug' ? 'gap-0 p-0' : 'px-1.5',
            ),
        className,
      )}
      {...props}
    >
      <TabsIndicator />
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({ className, value, ...props }: TabsPrimitive.Tab.Props) {
  const { variant, registerTab } = useTabsContext()

  useEffect(() => {
    if (value) registerTab(value)
  }, [value, registerTab])

  if (variant === 'pill') {
    return (
      <TabsPrimitive.Tab
        data-slot="tabs-trigger"
        data-value={value}
        render={(renderProps, { active }) => (
          <Button
            variant={active ? 'plain' : 'stealth'}
            {...(renderProps as ButtonProps)}
          />
        )}
        className={cn(
          "z-10 inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent text-sm font-medium whitespace-nowrap focus-visible:ring-1 focus-visible:outline-1 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          'data-active:text-m3-on-secondary data-active:bg-transparent',
          '[--tab-color-delay:230ms] data-active:[--button-hover-duration:0ms] data-active:[--tab-color-delay:0ms]',
          '[transition:color_230ms_ease_var(--tab-color-delay),background-color_var(--button-hover-duration)]!',
          'h-10 rounded-full border-0 px-5 py-2 hover:ring-0',
          className,
        )}
        value={value}
        {...props}
      />
    )
  }

  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      data-value={value}
      render={<RippleButton variant="surface" />}
      className={cn(
        'data-active:bg-m3-surface-container-high size-full flex-1 rounded-none px-3 py-1.5 text-sm font-medium data-active:shadow-none',
        variant === 'hug'
          ? 'border-0'
          : 'border-input/80 rounded-t-lg border border-b-0',
        className,
      )}
      value={value}
      {...props}
    />
  )
}

function TabsIndicator() {
  const { direction, variant } = useTabsContext()

  const getTransitionDelays = () => {
    const STAGGER_DELAY = variant === 'pill' ? 0.2 : 0.08
    const DURATION = variant === 'pill' ? 0.15 : 0.2

    const movingLeft = direction === 'left'
    const movingRight = direction === 'right'

    return {
      left: movingRight ? STAGGER_DELAY : 0,
      right: movingLeft ? STAGGER_DELAY : 0,
      top: 0,
      bottom: 0,
      duration: DURATION,
    }
  }

  const { duration, ...delays } = getTransitionDelays()

  return (
    <TabsPrimitive.Indicator
      className={cn(
        'absolute',
        variant === 'pill'
          ? 'bg-m3-secondary rounded-full'
          : 'bg-primary pointer-events-none z-10',
      )}
      style={{
        left: 'var(--active-tab-left)',
        right: 'var(--active-tab-right)',
        top:
          variant === 'pill'
            ? 'var(--active-tab-top)'
            : 'calc(var(--active-tab-top) + var(--active-tab-height) - 3px)',
        bottom: variant === 'pill' ? 'var(--active-tab-bottom)' : 0,
        transitionProperty: 'left, right, top, bottom',
        transitionDuration: `${duration}s`,
        transitionTimingFunction: 'cubic-bezier(0.4, 0, 0.2, 1)',
        transitionDelay: `${delays.left}s, ${delays.right}s, ${delays.top}s, ${delays.bottom}s`,
      }}
    />
  )
}

function TabsPanels({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="tabs-panels"
      className={cn(
        'relative flex min-h-0 flex-1 flex-col overflow-x-clip',
        className,
      )}
      {...props}
    />
  )
}

type TabsContentProps = TabsPrimitive.Panel.Props & {
  resetScrollOnExit?: boolean
}

function TabsContent({
  className,
  children,
  value,
  resetScrollOnExit,
  ...props
}: TabsContentProps) {
  const { currentValue, tabOrder } = useTabsContext()
  const isActive = currentValue === value
  const panelRef = useRef<HTMLDivElement>(null)
  const [exitComplete, setExitComplete] = useState(!isActive)
  if (resetScrollOnExit && isActive && exitComplete) setExitComplete(false)

  const nextIndex = tabOrder.indexOf(value ?? '')
  const currentIndex = tabOrder.indexOf(currentValue ?? '')
  const restingOffset =
    nextIndex === -1 || currentIndex === -1 || nextIndex === currentIndex
      ? 0
      : nextIndex < currentIndex
      ? -PANEL_OFFSET
      : PANEL_OFFSET

  function resetAfterExit(animation: AnimationDefinition) {
    const finishedExit = typeof animation === 'object'
      && 'opacity' in animation && animation.opacity === 0
    if (finishedExit && !isActive) {
      panelRef.current?.scrollTo({ top: 0, behavior: 'instant' })
      setExitComplete(true)
    }
  }

  const panel = (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        'text-sm outline-none',
        isActive ? 'relative flex-1' : 'absolute inset-x-0 top-0',
        className,
      )}
      value={value}
      keepMounted
      render={({
        onAnimationStart: _onAnimationStart,
        onAnimationEnd: _onAnimationEnd,
        onDrag: _onDrag,
        onDragStart: _onDragStart,
        onDragEnd: _onDragEnd,
        ...renderProps
      }) => (
        <motion.div
          {...renderProps}
          // Keep the scroll box available until the exit callback resets it.
          hidden={resetScrollOnExit ? exitComplete : renderProps.hidden}
          initial={{ opacity: 0 }}
          animate={isActive ? { x: 0, opacity: 1 } : { x: restingOffset, opacity: 0 }}
          transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
          onAnimationComplete={resetScrollOnExit ? resetAfterExit : undefined}
        >
          {children}
        </motion.div>
      )}
      {...props}
    />
  )

  return useRender({ render: panel, ref: resetScrollOnExit ? panelRef : undefined })
}

export const Tabs = Object.assign(TabsRoot, {
  List: TabsList,
  Trigger: TabsTrigger,
  Panels: TabsPanels,
  Content: TabsContent,
  Indicator: TabsIndicator,
})

export { useTabsContext }
