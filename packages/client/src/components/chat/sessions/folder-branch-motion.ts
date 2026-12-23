import { COLLAPSIBLE_DURATION_MS, COLLAPSIBLE_EASE, COLLAPSIBLE_FADE_OUT_MS, COLLAPSIBLE_TUCK_PX } from '@/lib/chat/collapsible-motion'

export const BRANCH_EASE = COLLAPSIBLE_EASE
export const BRANCH_DURATION_MS = COLLAPSIBLE_DURATION_MS
export const BRANCH_FADE_OUT_MS = COLLAPSIBLE_FADE_OUT_MS
const TUCK_OFFSET_PX = COLLAPSIBLE_TUCK_PX

export type BranchAnimations = {
  frame: number | null
  outer: Animation | null
  inner: Animation | null
  surfaced: Animation | null
  hiddenActive: HTMLElement | null
  stagedInner: HTMLElement | null
  stagedSurfaced: HTMLElement | null
  animatingElement: HTMLElement | null
}

export function createBranchAnimations(): BranchAnimations {
  return {
    frame: null,
    outer: null,
    inner: null,
    surfaced: null,
    hiddenActive: null,
    stagedInner: null,
    stagedSurfaced: null,
    animatingElement: null,
  }
}

/** Cancels active branch animations and restores any hidden or staged elements. */
export function cancelBranchAnimations(state: BranchAnimations) {
  if (state.frame !== null) cancelAnimationFrame(state.frame)
  state.outer?.cancel()
  state.inner?.cancel()
  state.surfaced?.cancel()
  state.hiddenActive?.style.removeProperty('visibility')
  state.stagedInner?.style.removeProperty('opacity')
  state.stagedSurfaced?.style.removeProperty('opacity')
  if (state.animatingElement) {
    delete state.animatingElement.dataset.branchAnimating
  }
  state.frame = null
  state.outer = null
  state.inner = null
  state.surfaced = null
  state.hiddenActive = null
  state.stagedInner = null
  state.stagedSurfaced = null
  state.animatingElement = null
}

/** Animates the branch container height with the shared folder motion curve. */
export function animateBranchHeight(
  element: HTMLElement,
  from: number,
  to: number,
) {
  return element.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: BRANCH_DURATION_MS,
    easing: BRANCH_EASE,
  })
}

/** Fades and gently tucks branch contents during expand or collapse. */
export function animateBranchSurface(
  element: HTMLElement,
  direction: 'in' | 'out',
) {
  const frames = direction === 'in'
    ? [
      { opacity: 0, transform: `translateY(-${TUCK_OFFSET_PX}px)` },
      { opacity: 1, transform: 'translateY(0px)' },
    ]
    : [
      { opacity: 1, transform: 'translateY(0px)' },
      { opacity: 0, transform: `translateY(-${TUCK_OFFSET_PX}px)` },
    ]
  return element.animate(frames, {
    duration: direction === 'in' ? BRANCH_DURATION_MS : BRANCH_FADE_OUT_MS,
    easing: BRANCH_EASE,
    fill: direction === 'out' ? 'forwards' : 'none',
  })
}

/** Glides the surfaced active row between its nested slot and collapsed slot. */
export function animateSurfacedRowGlide(
  surfacedContainer: HTMLElement,
  inner: HTMLElement,
  sessionId: string,
  direction: 'collapse' | 'expand',
): { animation: Animation | null; hiddenActive: HTMLElement | null } {
  const selector = `[data-session-row="${CSS.escape(sessionId)}"]`
  const nestedRow = inner.querySelector<HTMLElement>(selector)
  const surfacedRow = surfacedContainer.querySelector<HTMLElement>(selector)

  if (!nestedRow || !surfacedRow) {
    if (direction === 'expand') {
      return {
        animation: surfacedContainer.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: BRANCH_FADE_OUT_MS,
          easing: BRANCH_EASE,
          fill: 'forwards',
        }),
        hiddenActive: null,
      }
    }
    return { animation: null, hiddenActive: null }
  }

  const nestedRect = nestedRow.getBoundingClientRect()
  const surfacedRect = surfacedRow.getBoundingClientRect()
  const dy = nestedRect.top - surfacedRect.top
  const indent = Math.max(0, nestedRect.left - surfacedRect.left)

  nestedRow.style.visibility = 'hidden'

  if (Math.abs(dy) < 0.5 && indent < 0.5) {
    return { animation: null, hiddenActive: nestedRow }
  }

  const frames = direction === 'collapse'
    ? [
      {
        transform: `translateY(${dy}px)`,
        paddingInlineStart: `${indent}px`,
      },
      { transform: 'translateY(0px)', paddingInlineStart: '0px' },
    ]
    : [
      { transform: 'translateY(0px)', paddingInlineStart: '0px' },
      {
        transform: `translateY(${dy}px)`,
        paddingInlineStart: `${indent}px`,
      },
    ]

  const animation = surfacedContainer.animate(frames, {
    duration: BRANCH_DURATION_MS,
    easing: BRANCH_EASE,
    fill: direction === 'expand' ? 'forwards' : 'none',
  })

  return { animation, hiddenActive: nestedRow }
}
