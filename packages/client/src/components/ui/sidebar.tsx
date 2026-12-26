import { PanelLeftIcon, PanelRightIcon, PinUprightIcon } from '@/components/ui/icons'
import { useBreakpoint } from '@/hooks/breakpoint'
import { cn } from '@/lib/utils'
import { motion } from 'motion/react'
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

import { SIDEBAR_COLLAPSED_WIDTH } from '@cv/core/desktop'
import type { CollapsibleRootProps } from './collapsible'
import { Collapsible } from './collapsible'
import { Drawer } from './drawer'
import { OverlayScrollArea } from './overlay-scroll-area'
import { RippleButton, type RippleButtonProps } from './ripple-button'
import { type SidebarResize, useSidebarResize } from './sidebar-resize'
import { Surface } from './surface'

type SidebarContextValue = {
  side: 'left' | 'right'
  isMobile: boolean
  isOpen: boolean
  width: number
  collapsedWidth: number
  toggle: () => void
  pinned: boolean
  togglePinned: () => void
  open: () => void
  close: (ignorePin?: boolean) => void
  rootRef: React.RefObject<HTMLDivElement | null>
}

type SidebarShellProps = React.ComponentProps<'div'>

type SidebarRootProps = {
  children?: React.ReactNode
  side?: 'left' | 'right'
  width?: number
  collapsedWidth?: number
  pinned?: boolean
  defaultPinned?: boolean
  onPinnedChange?: (pinned: boolean) => void
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
}

type SidebarPanelProps = {
  resize?: SidebarResize
  children: React.ReactNode
  className?: string
}

const SidebarContext = createContext<SidebarContextValue | null>(null)

type ShellRef = React.RefObject<HTMLDivElement | null>

const SidebarShellContext = createContext<ShellRef | null>(null)

type SidebarLayer = 'collapsed' | 'expanded'

const SidebarLayerContext = createContext<SidebarLayer | null>(null)

const STATE_LAYER_TRANSITION = {
  duration: 0,
  ease: 'easeInOut',
} as const

const STATE_LAYER_EXIT_TRANSITION = {
  duration: 0.2,
  ease: 'easeInOut',
} as const

const COLLAPSED_ENTER_TRANSITION = {
  duration: 0,
  ease: 'easeInOut',
} as const

function useSidebar() {
  const ctx = useContext(SidebarContext)
  if (!ctx) throw new Error('Must be used within SidebarRoot')
  return ctx
}

function useOptionalSidebar() {
  return useContext(SidebarContext)
}

function useLayerActive() {
  const { isOpen } = useSidebar()
  const layer = useContext(SidebarLayerContext)
  if (!layer) return true
  return layer === 'expanded' ? isOpen : !isOpen
}

/**
 * Compose example:
 *
 *   <Sidebar side="left" width={64}>
 *     <Sidebar.Panel>
 *       <Sidebar.Collapsed>
 *         <Sidebar.Header className="items-center">
 *           <Sidebar.Toggle />
 *         </Sidebar.Header>
 *         <Sidebar.Content className="items-center">
 *            ...
 *         </Sidebar.Content>
 *         <Sidebar.Footer className="items-center">
 *            ...
 *         </Sidebar.Footer>
 *       </Sidebar.Collapsed>
 *       <Sidebar.Expanded>
 *         <Sidebar.Header>
 *           <Sidebar.Toggle />
 *         </Sidebar.Header>
 *         <Sidebar.Content>
 *           <Sidebar.Section>...</Sidebar.Section>
 *         </Sidebar.Content>
 *         <Sidebar.Footer>...</Sidebar.Footer>
 *       </Sidebar.Expanded>
 *     </Sidebar.Panel>
 *   </Sidebar>
 *
 * Read state anywhere below the root with `useSidebar()`.
 */
function SidebarShell({ className, children, ...props }: SidebarShellProps) {
  const shellRef = useRef<HTMLDivElement>(null)

  return (
    <SidebarShellContext.Provider value={shellRef}>
      <div ref={shellRef} className={cn('flex flex-row', className)} {...props}>
        {children}
      </div>
    </SidebarShellContext.Provider>
  )
}

function SidebarRoot({
  side = 'left',
  pinned,
  defaultPinned = false,
  onPinnedChange,
  defaultCollapsed = true,
  onCollapsedChange,
  width = 64,
  collapsedWidth = SIDEBAR_COLLAPSED_WIDTH,
  children,
}: SidebarRootProps) {
  const isMobile = useBreakpoint('lg')
  const [isOpen, setIsOpen] = useState(!defaultCollapsed)
  const [internalPinned, setInternalPinned] = useState(defaultPinned)
  const localRef = useRef<HTMLDivElement>(null)
  const rootRef = useContext(SidebarShellContext) ?? localRef

  const isPinned = !isMobile && (pinned !== undefined ? pinned : internalPinned)

  const togglePinned = useCallback(() => {
    const next = !isPinned
    if (pinned === undefined) {
      setInternalPinned(next)
    }
    onPinnedChange?.(next)
  }, [isPinned, pinned, onPinnedChange])

  const open = useCallback(() => {
    setIsOpen(true)
    onCollapsedChange?.(false)
  }, [onCollapsedChange])

  const close = useCallback(
    (ignorePin?: boolean) => {
      if (!ignorePin && isPinned) return
      setIsOpen(false)
      onCollapsedChange?.(true)
    },
    [isPinned, onCollapsedChange],
  )

  const toggle = useCallback(() => {
    setIsOpen((prev) => {
      const next = !prev
      onCollapsedChange?.(!next)
      return next
    })
  }, [onCollapsedChange])

  return (
    <SidebarContext.Provider
      value={{
        side,
        isMobile,
        isOpen,
        width,
        collapsedWidth,
        pinned: isPinned,
        togglePinned,
        toggle,
        open,
        close,
        rootRef,
      }}
    >
      {children}
    </SidebarContext.Provider>
  )
}

function getSidebarStyle(
  width: number,
  collapsedWidth: number,
  pixels?: number,
): React.CSSProperties {
  return {
    '--sidebar-width': pixels
      ? `clamp(320px, ${pixels}px, 100vw - 560px)`
      : `calc(var(--spacing) * ${width})`,
    '--sidebar-collapsed-width': `calc(var(--spacing) * ${collapsedWidth})`,
    '--sidebar-inset': 'calc((var(--sidebar-collapsed-width) - var(--spacing) * 9) / 2)',
  } as React.CSSProperties
}

function SidebarPanelInner({
  children,
  dragging,
}: {
  children: React.ReactNode
  dragging?: boolean
}) {
  return (
    <div
      className={cn(
        'relative flex h-full w-(--sidebar-width) max-w-full shrink-0 flex-col transition-[width] duration-200 ease-in-out',
        dragging && 'transition-none',
      )}
    >
      {children}
    </div>
  )
}

function SidebarPanelDesktop({
  isOpen,
  resize,
  children,
  className,
}: SidebarPanelProps & { isOpen: boolean }) {
  const { side, close, rootRef, pinned, width, collapsedWidth } = useSidebar()
  const sidebarRef = useRef<HTMLDivElement>(null)
  const { pixels, dragging, handle } = useSidebarResize(side, sidebarRef, resize)

  useEffect(() => {
    if (!isOpen || pinned) return

    const listener = (event: MouseEvent | TouchEvent) => {
      const sidebar = sidebarRef.current
      const root = rootRef.current
      const target = event.target as Node

      if (!sidebar || !root) return
      if (sidebar.contains(target)) return

      // Don't close if clicking on another sidebar
      if ((target as HTMLElement).closest?.('[data-slot="sidebar-panel"]')) {
        return
      }

      if (root.contains(target)) close()
    }

    document.addEventListener('mousedown', listener)
    document.addEventListener('touchstart', listener)

    return () => {
      document.removeEventListener('mousedown', listener)
      document.removeEventListener('touchstart', listener)
    }
  }, [isOpen, close, rootRef, pinned])

  return (
    <Surface
      ref={sidebarRef}
      data-slot='sidebar-panel'
      data-side={side}
      data-collapsed={!isOpen}
      data-resizing={dragging ? '' : undefined}
      style={getSidebarStyle(width, collapsedWidth, resize ? pixels : undefined)}
      className={cn(
        'group/sidebar sticky top-0 flex h-dvh shrink-0 flex-col self-start overflow-clip rounded-none border-0 px-0 py-0 transition-[width,background-color] duration-200 ease-in-out',
        dragging && 'transition-none',
        isOpen && (side === 'left' ? 'border-r' : 'border-l'),
        !isOpen ? 'w-(--sidebar-collapsed-width) bg-transparent' : 'w-(--sidebar-width)',
        className,
      )}
    >
      <SidebarPanelInner dragging={dragging}>{children}</SidebarPanelInner>
      {isOpen && handle}
    </Surface>
  )
}

function SidebarPanelMobile({
  isOpen,
  onClose,
  children,
  className,
}: SidebarPanelProps & {
  isOpen: boolean
  onClose: () => void
}) {
  const { side, width, collapsedWidth } = useSidebar()

  return (
    <Drawer.Root
      direction={side}
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
    >
      <Drawer.Content
        data-slot='sidebar-panel'
        data-collapsed={!isOpen}
        style={getSidebarStyle(width, collapsedWidth)}
        className={cn(
          'flex flex-col pt-6',
          side === 'left'
            ? 'data-[vaul-drawer-direction=left]:w-(--sidebar-width) data-[vaul-drawer-direction=left]:max-w-full data-[vaul-drawer-direction=left]:sm:max-w-(--sidebar-width)'
            : 'data-[vaul-drawer-direction=right]:w-(--sidebar-width) data-[vaul-drawer-direction=right]:max-w-full data-[vaul-drawer-direction=right]:sm:max-w-(--sidebar-width)',
          className,
        )}
      >
        <SidebarPanelInner>{children}</SidebarPanelInner>
      </Drawer.Content>
    </Drawer.Root>
  )
}

function SidebarPanel({ children, className, resize }: SidebarPanelProps) {
  const { isMobile, isOpen, close } = useSidebar()

  if (isMobile) {
    return (
      <SidebarPanelMobile isOpen={isOpen} onClose={close} className={className}>
        {children}
      </SidebarPanelMobile>
    )
  }

  return (
    <SidebarPanelDesktop resize={resize} isOpen={isOpen} className={className}>
      {children}
    </SidebarPanelDesktop>
  )
}

function SidebarExpanded({ children, className }: React.ComponentProps<'div'>) {
  const { isOpen, isMobile } = useSidebar()

  return (
    <motion.div
      data-slot='sidebar-expanded'
      inert={!isOpen}
      initial={false}
      animate={{
        opacity: isOpen ? 1 : 0,
        visibility: isOpen ? 'visible' : 'hidden',
      }}
      transition={isOpen ? STATE_LAYER_TRANSITION : STATE_LAYER_EXIT_TRANSITION}
      className={cn(
        'flex flex-col overflow-clip',
        isMobile
          ? 'h-full w-full'
          : 'absolute inset-y-0 left-0 w-(--sidebar-width) transition-[width] duration-200 ease-in-out group-data-resizing/sidebar:transition-none',
        className,
      )}
    >
      <SidebarLayerContext.Provider value='expanded'>
        {children}
      </SidebarLayerContext.Provider>
    </motion.div>
  )
}

function SidebarCollapsed({
  children,
  className,
}: React.ComponentProps<'div'>) {
  const { isOpen, isMobile } = useSidebar()

  if (isMobile) return null

  return (
    <motion.div
      data-slot='sidebar-collapsed'
      inert={isOpen}
      initial={false}
      animate={{
        opacity: isOpen ? 0 : 1,
        visibility: isOpen ? 'hidden' : 'visible',
      }}
      transition={isOpen ? STATE_LAYER_EXIT_TRANSITION : COLLAPSED_ENTER_TRANSITION}
      className={cn(
        'absolute inset-y-0 left-0 flex w-(--sidebar-collapsed-width) flex-col overflow-clip',
        className,
      )}
    >
      <SidebarLayerContext.Provider value='collapsed'>
        {children}
      </SidebarLayerContext.Provider>
    </motion.div>
  )
}

function SidebarItem({
  children,
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-item'
      className={cn(
        'flex w-full min-w-0 flex-col py-1 first:pt-(--sidebar-inset,0.5rem) last:pb-(--sidebar-inset,0.5rem)',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}

function SidebarLabel({ children, className }: React.ComponentProps<'div'>) {
  return (
    <Sidebar.Item
      data-slot='sidebar-label'
      className={cn('font-bold lg:px-4', className)}
    >
      {children}
    </Sidebar.Item>
  )
}

type SidebarToggleProps =
  & React.ComponentProps<'div'>
  & Pick<RippleButtonProps, 'variant' | 'size'>

function SidebarToggle({
  variant = 'stealth',
  size = 'icon',
  className,
  children,
  ...props
}: SidebarToggleProps) {
  const { toggle, isMobile, side, pinned, togglePinned, isOpen } = useSidebar()
  const layer = useContext(SidebarLayerContext)
  // Keep each layer's geometry stable while it fades out
  const isExpanded = layer ? layer === 'expanded' : isOpen

  if (isMobile) {
    if (!children) return null
    return (
      <Sidebar.Item {...props} data-slot='sidebar-toggle'>
        <div
          className={cn(
            'mb-1 flex items-center gap-1',
            side === 'right' && 'justify-end',
          )}
        >
          {children}
        </div>
      </Sidebar.Item>
    )
  }

  const toggleButton = (
    <RippleButton
      onClick={toggle}
      aria-label={side === 'left' ? 'Toggle sessions' : 'Toggle session details'}
      aria-expanded={isOpen}
      variant={variant}
      size={size}
      className={className}
    >
      {side === 'left' ? <PanelLeftIcon /> : <PanelRightIcon />}
    </RippleButton>
  )

  if (!isExpanded) {
    return (
      <Sidebar.Item {...props} data-slot='sidebar-toggle' className='w-auto'>
        {toggleButton}
      </Sidebar.Item>
    )
  }

  const pinButton = (
    <RippleButton
      onClick={togglePinned}
      aria-label={pinned ? 'Unpin sidebar' : 'Pin sidebar'}
      variant='stealth'
      size='icon'
      className={cn(
        'size-9 opacity-50 hover:opacity-100',
        pinned && 'text-primary opacity-100',
      )}
    >
      <PinUprightIcon
        className={cn(
          'transition-transform',
          pinned && (side === 'left' ? 'rotate-45' : '-rotate-45'),
        )}
      />
    </RippleButton>
  )

  return (
    <Sidebar.Item {...props} data-slot='sidebar-toggle'>
      <div
        className={cn(
          'mb-1 flex items-center justify-between',
          side === 'right' && 'flex-row-reverse',
        )}
      >
        {children
          ? (
            <div className='flex items-center gap-1'>
              {children}
              {pinButton}
            </div>
          )
          : pinButton}
        {toggleButton}
      </div>
    </Sidebar.Item>
  )
}

function SidebarSection({
  label,
  children,
  className,
  ...props
}: CollapsibleRootProps & {
  label?: string
}) {
  return (
    <Collapsible
      defaultOpen
      className={cn('flex flex-col', className)}
      {...props}
    >
      <Collapsible.Trigger className='bg-m3-surface-container mx-0 w-full shrink-0 overflow-hidden border-x-0! font-bold whitespace-nowrap'>
        {label}
      </Collapsible.Trigger>
      <Collapsible.Content
        className={cn('flex flex-col gap-2 px-0', className)}
      >
        {children}
      </Collapsible.Content>
    </Collapsible>
  )
}

function SidebarHeader({ children, className }: React.ComponentProps<'div'>) {
  const active = useLayerActive()

  return (
    <div
      data-slot='sidebar-header'
      inert={!active}
      style={{ opacity: active ? undefined : 0 }}
      className={cn('flex w-full flex-col gap-2 px-(--sidebar-inset,0.5rem)', className)}
    >
      {children}
    </div>
  )
}

type SidebarContentProps = SidebarPanelProps & { scrollable?: boolean }

function SidebarContent({
  children,
  className,
  scrollable = true,
}: SidebarContentProps) {
  if (scrollable) {
    return (
      <OverlayScrollArea
        data-slot='sidebar-content'
        className='w-full flex-1'
        contentClassName={cn('flex flex-col py-2', className)}
      >
        {children}
      </OverlayScrollArea>
    )
  }

  return (
    <div
      data-slot='sidebar-content'
      className={cn(
        'flex min-h-0 w-full flex-1 flex-col overflow-clip py-2',
        className,
      )}
    >
      {children}
    </div>
  )
}

function SidebarFooter({ children, className }: React.ComponentProps<'div'>) {
  const active = useLayerActive()

  return (
    <div
      data-slot='sidebar-footer'
      inert={!active}
      style={{ opacity: active ? undefined : 0 }}
      className={cn(
        'mt-auto flex w-full flex-col gap-2 px-(--sidebar-inset,0.5rem) pb-(--sidebar-inset,0.5rem)',
        className,
      )}
    >
      {children}
    </div>
  )
}

export const Sidebar = Object.assign(SidebarRoot, {
  Shell: SidebarShell,
  Panel: SidebarPanel,
  Collapsed: SidebarCollapsed,
  Expanded: SidebarExpanded,
  Header: SidebarHeader,
  Content: SidebarContent,
  Footer: SidebarFooter,
  Item: SidebarItem,
  Label: SidebarLabel,
  Toggle: SidebarToggle,
  Section: SidebarSection,
})

export { useOptionalSidebar, useSidebar }

export type { SidebarContentProps, SidebarRootProps, SidebarShellProps }
