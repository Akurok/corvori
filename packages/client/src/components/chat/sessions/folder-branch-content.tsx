import { cn } from '@/lib/utils'
import { useReducedMotion } from 'motion/react'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'

import { animateBranchHeight, animateBranchSurface, animateSurfacedRowGlide, type BranchAnimations, cancelBranchAnimations, createBranchAnimations } from './folder-branch-motion'

type SurfacedSnapshot = {
  id: string
  node: ReactNode
}

type TransitionMemory = {
  open: boolean
  surfaced: SurfacedSnapshot | null
}

type FolderBranchContentProps = {
  id?: string
  open: boolean
  disabled: boolean
  ready: boolean
  surfacedId?: string | null
  surfaced?: ReactNode
  children: ReactNode
}

/** Animates folder branch transitions while keeping an active session surfaced when collapsed. */
export function FolderBranchContent({
  id,
  open,
  disabled,
  ready,
  surfacedId,
  surfaced,
  children,
}: FolderBranchContentProps) {
  const currentSurfacedId = !open && surfacedId && surfaced ? surfacedId : null
  const currentSurfaced: SurfacedSnapshot | null = currentSurfacedId
    ? { id: currentSurfacedId, node: surfaced }
    : null

  const [retainingBranch, setRetainingBranch] = useState(open)
  const [outgoingSurfaced, setOutgoingSurfaced] = useState<SurfacedSnapshot | null>(null)
  const [memory, setMemory] = useState<TransitionMemory>({
    open,
    surfaced: currentSurfaced,
  })

  if (
    memory.open !== open
    || (memory.surfaced?.id ?? null) !== currentSurfacedId
  ) {
    const openChanged = memory.open !== open
    const prevSurfaced = memory.surfaced
    setMemory({ open, surfaced: currentSurfaced })

    if (open && !retainingBranch) setRetainingBranch(true)

    if (openChanged) {
      if (open && prevSurfaced) setOutgoingSurfaced(prevSurfaced)
      else if (!open && outgoingSurfaced) setOutgoingSurfaced(null)
    } else if (!open && prevSurfaced && !currentSurfacedId) {
      setOutgoingSurfaced(prevSurfaced)
    } else if (!open && currentSurfacedId && outgoingSurfaced) {
      setOutgoingSurfaced(null)
    }
  }

  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const surfacedRef = useRef<HTMLDivElement>(null)
  const animations = useRef(createBranchAnimations())
  const height = useRef(0)
  const initial = useRef(true)
  const prevOpen = useRef(open)
  const prevSurfacedId = useRef<string | null>(currentSurfacedId)
  const pendingReveal = useRef(false)
  const reducedMotion = useReducedMotion()

  const outgoingSurfacedId = outgoingSurfaced?.id ?? null
  const holdingSurfaced = open && Boolean(outgoingSurfacedId) && !ready
  const activeSurfaced = currentSurfaced ?? outgoingSurfaced
  const showBranch = open || retainingBranch
  const overlayOutgoingBranch = !open && retainingBranch && Boolean(activeSurfaced)
  const overlayOutgoingSurfaced = Boolean(outgoingSurfaced) && !holdingSurfaced
  const interactive = open || Boolean(currentSurfacedId)

  useLayoutEffect(() => {
    if (!initial.current) return
    if (open && !ready) return
    // Initial sidebar population needs no motion; later user actions do.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        initial.current = false
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [open, ready])

  useLayoutEffect(() => {
    const element = outer.current
    if (!element) return

    const openChanged = prevOpen.current !== open
    const surfacedChanged = prevSurfacedId.current !== currentSurfacedId
    prevOpen.current = open
    prevSurfacedId.current = currentSurfacedId

    if (openChanged && open) pendingReveal.current = true
    if (!open) pendingReveal.current = false

    const needsUnmount = (!open && retainingBranch)
      || (Boolean(outgoingSurfacedId) && !holdingSurfaced)

    const releaseLayout = () => {
      cancelBranchAnimations(animations.current)
      if (open || currentSurfacedId) {
        element.style.removeProperty('height')
        element.style.removeProperty('overflow')
      }
    }

    // Hold animations and clipping until React unmounts the outgoing layer.
    const finish = () => {
      if (needsUnmount) {
        animations.current.outer = null
        if (!open && retainingBranch) setRetainingBranch(false)
        if (outgoingSurfacedId && !holdingSurfaced) setOutgoingSurfaced(null)
        return
      }
      releaseLayout()
    }

    const hidePendingLayers = () => {
      if (!open && retainingBranch && inner.current) {
        inner.current.style.opacity = '0'
        animations.current.stagedInner = inner.current
      }
      if (outgoingSurfacedId && !holdingSurfaced && surfacedRef.current) {
        surfacedRef.current.style.opacity = '0'
        animations.current.stagedSurfaced = surfacedRef.current
      }
    }

    const measureTarget = () => {
      if (holdingSurfaced) {
        return (
          surfacedRef.current?.getBoundingClientRect().height ?? height.current
        )
      }
      if (open) return inner.current?.getBoundingClientRect().height ?? 0
      if (currentSurfacedId) {
        return surfacedRef.current?.getBoundingClientRect().height ?? 0
      }
      return 0
    }

    const runResize = (next: number, fromObserver: boolean) => {
      const from = animations.current.outer
        ? element.getBoundingClientRect().height
        : height.current

      const expandingFromSurfaced = !fromObserver && open && ready
        && Boolean(outgoingSurfacedId)
      const transitioning = !fromObserver
        && (openChanged || surfacedChanged || expandingFromSurfaced)

      if (
        next === height.current
        && !animations.current.outer
        && animations.current.frame === null
        && !transitioning
      ) {
        finish()
        return
      }

      cancelBranchAnimations(animations.current)
      height.current = next
      element.style.height = `${next}px`
      element.style.overflow = 'hidden'

      const pageShrinking = inner.current?.querySelector('[data-page-shrinking]')
      const childAnimating = fromObserver
        && Boolean(inner.current?.querySelector('[data-branch-animating]'))
      const skipMotion = initial.current
        || reducedMotion
        || disabled
        || Boolean(pageShrinking)
        || childAnimating
        || holdingSurfaced
        || !element.animate

      if (
        skipMotion
        || (from === next && !outgoingSurfacedId && !overlayOutgoingBranch)
      ) {
        hidePendingLayers()
        return finish()
      }

      element.dataset.branchAnimating = ''
      animations.current.animatingElement = element
      const outerAnim = animateBranchHeight(element, from, next)
      animations.current.outer = outerAnim
      outerAnim.onfinish = finish

      runLayerMotion(animations.current, {
        open,
        next,
        retainingBranch,
        currentSurfacedId,
        outgoingSurfacedId,
        surfacedChanged,
        pendingReveal,
        inner: inner.current,
        surfaced: surfacedRef.current,
      })
    }

    const deferSurfacedExpand = open
      && ready
      && Boolean(outgoingSurfacedId)
      && !initial.current
      && !reducedMotion
      && !disabled
      && Boolean(element.animate)

    if (deferSurfacedExpand) {
      // Wait one frame so cached child queries and store sync populate nested rows.
      const currentHeight = animations.current.outer
        ? element.getBoundingClientRect().height
        : height.current
      cancelBranchAnimations(animations.current)
      height.current = currentHeight
      element.style.height = `${currentHeight}px`
      element.style.overflow = 'hidden'
      if (inner.current) {
        inner.current.style.opacity = '0'
        animations.current.stagedInner = inner.current
      }
      animations.current.frame = requestAnimationFrame(() => {
        animations.current.frame = null
        animations.current.stagedInner?.style.removeProperty('opacity')
        animations.current.stagedInner = null
        runResize(measureTarget(), false)
      })
    } else {
      runResize(measureTarget(), false)
    }

    if (!open || holdingSurfaced || !inner.current) return

    const content = inner.current
    const observer = new ResizeObserver(() => {
      if (animations.current.frame !== null) return
      const next = content.getBoundingClientRect().height
      if (next !== height.current) runResize(next, true)
    })
    observer.observe(content)

    return () => observer.disconnect()
  }, [
    open,
    ready,
    retainingBranch,
    currentSurfacedId,
    outgoingSurfacedId,
    holdingSurfaced,
    overlayOutgoingBranch,
    reducedMotion,
    disabled,
  ])

  useLayoutEffect(() => {
    const active = animations.current
    return () => cancelBranchAnimations(active)
  }, [])

  return (
    <div
      ref={outer}
      id={id}
      data-slot='collapsible-content'
      className='relative'
      inert={!interactive}
      aria-hidden={!interactive || undefined}
    >
      {activeSurfaced && (
        <div
          ref={surfacedRef}
          data-surfaced-session={activeSurfaced.id}
          inert={overlayOutgoingSurfaced}
          aria-hidden={overlayOutgoingSurfaced || undefined}
          className={cn(
            'z-10',
            overlayOutgoingSurfaced
              ? 'pointer-events-none absolute inset-x-0 top-0'
              : 'relative',
          )}
        >
          {activeSurfaced.node}
        </div>
      )}
      {showBranch && (
        <div
          ref={inner}
          inert={!open || holdingSurfaced}
          aria-hidden={!open || holdingSurfaced || undefined}
          className={cn(
            (overlayOutgoingBranch || holdingSurfaced)
              && 'pointer-events-none absolute inset-x-0 top-0',
            holdingSurfaced && 'invisible',
          )}
        >
          {children}
        </div>
      )}
    </div>
  )
}

type LayerMotionInput = {
  open: boolean
  next: number
  retainingBranch: boolean
  currentSurfacedId: string | null
  outgoingSurfacedId: string | null
  surfacedChanged: boolean
  pendingReveal: { current: boolean }
  inner: HTMLElement | null
  surfaced: HTMLElement | null
}

/** Coordinates fade, tuck, and active-row glide animations for the branch layers. */
function runLayerMotion(state: BranchAnimations, input: LayerMotionInput) {
  if (input.open) {
    // Measure resting nested row before tucking inner vertically.
    if (input.outgoingSurfacedId && input.surfaced && input.inner) {
      const glide = animateSurfacedRowGlide(
        input.surfaced,
        input.inner,
        input.outgoingSurfacedId,
        'expand',
      )
      state.surfaced = glide.animation
      state.hiddenActive = glide.hiddenActive
    }
    if (input.pendingReveal.current && input.next > 0 && input.inner) {
      input.pendingReveal.current = false
      state.inner = animateBranchSurface(input.inner, 'in')
    }
    return
  }

  if (input.retainingBranch && input.inner) {
    if (input.currentSurfacedId && input.surfaced) {
      const glide = animateSurfacedRowGlide(
        input.surfaced,
        input.inner,
        input.currentSurfacedId,
        'collapse',
      )
      state.surfaced = glide.animation
      state.hiddenActive = glide.hiddenActive
    }
    state.inner = animateBranchSurface(input.inner, 'out')
    return
  }

  if (!input.surfaced) return
  if (input.currentSurfacedId && input.surfacedChanged) {
    state.surfaced = animateBranchSurface(input.surfaced, 'in')
  } else if (input.outgoingSurfacedId) {
    state.surfaced = animateBranchSurface(input.surfaced, 'out')
  }
}
