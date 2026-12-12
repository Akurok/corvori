import { useWindowControls, useWindowMetadata } from '@/hooks/chat/messages'
import type { MessageRow } from '@/lib/chat/rows'
import type { ScrollLayoutAnchor } from '@/lib/scroll-layout'
import { type CSSProperties, type ReactNode, useLayoutEffect, useMemo, useRef } from 'react'
import type { WindowVirtualizerHandle } from 'virtua'

import { MessageRowView } from '../message-row-view'
import { useTranscriptRows } from './message-list'
import { MessageRows } from './message-list-content'
import { MessageListContext } from './message-list-context'
import { trackTranscriptSelection } from './transcript-selection'

type Props = {
  innerStyle: CSSProperties
  showBackgrounds: boolean
  children: ReactNode
  editing: boolean
  toolbar: ReactNode
}

function renderRow(row: MessageRow) {
  return <MessageRowView key={row.key} row={row} />
}

function nearBottom(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 32
}

/** Reuse the transcript pipeline, keeping scroll and follow local to the panel. */
export function PanelTranscript(
  { innerStyle, showBackgrounds, children, editing, toolbar }: Props,
) {
  const { rows, editingRowIndex } = useTranscriptRows()
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const virtualizer = useRef<WindowVirtualizerHandle>(null)
  const follow = useRef(true)
  const meta = useWindowMetadata()
  const { extendOlder, extendNewer } = useWindowControls()

  // Keep the opening lines in view when a preview expands at the end of the chat.
  const layout = useMemo(() => ({
    scrollRef: viewport,
    topPadding: 0,
    bottomPadding: 0,
    releaseFollow() {
      follow.current = false
    },
    resumeFollow() {
      follow.current = true
    },
    onLayoutChange(anchor?: ScrollLayoutAnchor) {
      if (anchor === 'top') follow.current = false
    },
    trackPendingLayout() {
      // Both animation completion and effect cleanup can release the same layout.
      let pending = true
      return () => {
        if (pending && viewport.current) follow.current = nearBottom(viewport.current)
        pending = false
      }
    },
  }), [])

  useLayoutEffect(() => {
    const scroller = viewport.current!
    const body = content.current!
    const untrack = trackTranscriptSelection(scroller)
    let frame = 0
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (follow.current && !editing) scroller.scrollTop = scroller.scrollHeight
      })
    })
    resize.observe(scroller)
    resize.observe(body)
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      untrack()
    }
  }, [editing])

  return (
    <>
      <div
        ref={viewport}
        data-slot='panel-transcript'
        className='@container min-h-0 w-full flex-1 overflow-y-auto overscroll-contain'
        onScroll={event => {
          follow.current = nearBottom(event.currentTarget)
        }}
      >
        <div ref={content} className='py-3'>
          <MessageRows
            viewport={viewport}
            rows={rows}
            editingRowIndex={editingRowIndex}
            showBackgrounds={showBackgrounds}
            innerStyle={{
              ...innerStyle,
              width: 'calc(100% - 3.5rem)',
              '--message-column-margin': '1.75rem',
            } as CSSProperties}
            hasHeaderContainer={meta.canLoadOlder}
            topPaddingStyle={{}}
            hasMore={meta.canLoadOlder}
            isLoadingOlder={meta.isLoadingOlder}
            onLoadMore={extendOlder}
            hasNewer={meta.canLoadNewer}
            isLoadingNewer={meta.isLoadingNewer}
            onLoadNewer={extendNewer}
            shiftItems={false}
            virtuaRef={virtualizer}
            renderRow={renderRow}
          />
          <MessageListContext value={layout}>{children}</MessageListContext>
        </div>
      </div>
      {editing && toolbar}
    </>
  )
}
