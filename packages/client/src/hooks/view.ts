import { leavesView, registerNavigationGuard } from '@/lib/navigation'
import type { SegmentOptions, ViewSegment } from '@/lib/view'
import { findViewSegment, formatViewPath, parseViewPath, parseViewSegments, viewSearch, withoutViewSegment, withViewSegment } from '@/lib/view'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearch } from 'wouter'
import { useLocationProperty } from 'wouter/use-browser-location'

export type ViewHandle = {
  /** Whether this view's segment is present in the current path. */
  active: boolean
  value?: string
  /** Opens the view and pushes history. */
  open: (value?: string) => void
  /** Changes the value in place without a history entry. */
  setValue: (value: string | undefined, options?: SegmentOptions) => void
  /** Closes this view and anything nested below it. */
  close: () => void
  /** Switches to another view, dropping this view and its children. */
  switchTo: (name: string, value?: string) => void
}

/** The whole view path. Re-renders whenever any part of it changes. */
export function useViewPath(): ViewSegment[] {
  const search = useSearch()
  return useMemo(() => parseViewPath(search), [search])
}

const noSegment = () => ''

/** Granular subscription for a segment of the current path. */
function useViewSegment(name: string): ViewSegment | undefined {
  const formatted = useLocationProperty(
    useCallback(() => {
      const segment = findViewSegment(parseViewPath(location.search), name)
      return segment ? formatViewPath([segment]) : ''
    }, [name]),
    noSegment,
  )

  return useMemo(() => parseViewSegments(formatted)[0], [formatted])
}

/** Rewrites the current path, keeping the pathname and other parameters. */
function useViewNavigate() {
  const [, navigate] = useLocation()

  return useCallback(
    (update: (path: ViewSegment[]) => ViewSegment[], replace: boolean) => {
      // Read at the last moment: nothing here subscribes to the path
      const search = window.location.search
      const next = viewSearch(search, update(parseViewPath(search)))
      const { pathname, hash } = window.location
      navigate(`${pathname}${next ? `?${next}` : ''}${hash}`, { replace })
    },
    [navigate],
  )
}

export function useView(name: string): ViewHandle {
  const segment = useViewSegment(name)
  const go = useViewNavigate()

  return useMemo<ViewHandle>(
    () => ({
      active: segment !== undefined,
      value: segment?.value,
      open: (value) =>
        go((path) => withViewSegment(path, { name, value }), false),
      setValue: (value, options) =>
        go((path) => withViewSegment(path, { name, value }, options), true),
      close: () => go((path) => withoutViewSegment(path, name), false),
      switchTo: (target, value) =>
        go(
          (path) =>
            withViewSegment(withoutViewSegment(path, name), {
              name: target,
              value,
            }),
          false,
        ),
    }),
    [go, name, segment],
  )
}

export type ViewCloseGuard = {
  pending: boolean
  confirm: () => void
  cancel: () => void
  /** Lets an explicit save or discard close the view without prompting again. */
  allow: (action: () => void) => void
}

/** Keeps a dirty view open until the user accepts the attempted navigation. */
export function useViewCloseGuard(
  name: string,
  { isDirty, onDiscard }: { isDirty: boolean; onDiscard: () => void },
): ViewCloseGuard {
  const [resume, setResume] = useState<(() => void) | null>(null)
  const bypass = useRef(false)

  useLayoutEffect(() => {
    if (!isDirty) return
    return registerNavigationGuard({
      blocks: (from, to) => !bypass.current && leavesView(name, from, to),
      prompt: (action) => setResume(() => action),
    })
  }, [name, isDirty])

  const allow = useCallback((action: () => void) => {
    bypass.current = true
    try {
      action()
    } finally {
      bypass.current = false
    }
  }, [])

  const cancel = useCallback(() => setResume(null), [])
  const confirm = useCallback(() => {
    if (!resume) return
    cancel()
    onDiscard()
    allow(resume)
  }, [allow, cancel, onDiscard, resume])

  return { pending: resume !== null, confirm, cancel, allow }
}
