import { RippleButton } from '@/components/ui/ripple-button'
import { Spinner } from '@/components/ui/spinner'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { useMutation, useQuery } from 'convex/react'
import { type CSSProperties, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useSearch } from 'wouter'
import { DocumentActivity } from './activity'
import { Library } from './library'
import { PageTree } from './page-tree'
import { usePanels } from './panels'
import { pagePath, type View } from './types'
import './workspace.css'

const Manuscript = lazy(() => import('./manuscript'))
const AgentPanel = lazy(() => import('./agent-panel'))

export default function Workspace() {
  const [path, navigate] = useLocation()
  const search = new URLSearchParams(useSearch())
  const token = search.get('join')
  const agent = search.get('agent')
  const [view, setView] = useState<View>('All documents')
  const pages = useQuery(api.documents.list)
  const join = useMutation(api.documents.join)
  const current = pages?.find(p => pagePath(p._id) === path && !p.archived)
  const opened = useRef<string>(undefined)
  const save = useRef<() => Promise<void>>(null)
  const beforeSend = useCallback(async () => {
    if (!save.current) throw new Error('Wait for the document to open.')
    await save.current()
  }, [])
  const data = useQuery(api.documents.get, current ? { documentId: current._id } : 'skip')
  const panels = usePanels(!!current)
  const { measure, sizes, compact, visible, drawer, open, toggle, resize, revealAgent } =
    panels
  useEffect(() => open(undefined), [path, open, compact])
  useEffect(() => {
    if (!agent || agent !== current?.sessionId || !revealAgent) return
    revealAgent()
    navigate(path, { replace: true })
  }, [agent, current?.sessionId, path, navigate, revealAgent])
  useEffect(() => {
    if (!pages) return
    // Archiving another branch from the sidebar should leave this editor open.
    if (!current && !token && opened.current === path) {
      navigate('/documents', { replace: true })
    }
    opened.current = current ? path : undefined
  }, [pages, current, token, path, navigate])
  if (token) {
    return (
      <div className='m-auto'>
        <RippleButton
          onClick={() =>
            void join({ token }).then(id => navigate(pagePath(id), { replace: true }))
              .catch(error => toastError(error, 'Unable to join document'))}
        >
          Join shared document
        </RippleButton>
      </div>
    )
  }
  if (!pages) return <Spinner className='m-auto' aria-label='Loading' />
  return (
    <DocumentActivity pages={pages}>
      <div
        ref={measure}
        className='documents'
        data-compact={compact}
        style={{
          '--doc-left': sizes.left.value + 'px',
          '--doc-right': sizes.right.value + 'px',
        } as CSSProperties}
        onKeyDown={e => {
          if (e.key === 'Escape') open(undefined)
        }}
      >
        {drawer && (
          <button
            aria-label='Close drawer'
            className='doc-shade'
            onClick={() => open(undefined)}
          />
        )}
        <aside
          className='doc-pages'
          inert={!visible('pages')}
        >
          <PageTree
            pages={pages}
            current={current}
            view={view}
            close={() => open(undefined)}
            change={next => {
              navigate('/documents')
              setView(next)
              open(undefined)
            }}
          />
          {resize('left')}
        </aside>
        {current
          ? data
            ? (
              <Suspense fallback={<Spinner className='m-auto' aria-label='Loading' />}>
                <Manuscript
                  key={current._id}
                  ref={save}
                  pages={pages}
                  current={current}
                  data={data}
                  toggle={toggle}
                />
                <aside
                  className='doc-agent'
                  inert={!visible('agent')}
                >
                  {resize('right')}
                  <AgentPanel
                    key={current._id}
                    visible={visible('agent')}
                    data={data}
                    beforeSend={beforeSend}
                    close={() => toggle('agent')}
                  />
                </aside>
              </Suspense>
            )
            : <Spinner className='m-auto' aria-label='Loading' />
          : <Library pages={pages} view={view} toggle={() => toggle('pages')} />}
      </div>
    </DocumentActivity>
  )
}
