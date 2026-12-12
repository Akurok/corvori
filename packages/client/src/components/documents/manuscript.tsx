import { NotificationInboxButton } from '@/components/chat/notifications/notification-inbox'
import { RippleButton } from '@/components/ui'
import { PanelLeftIcon, PanelRightIcon } from '@/components/ui/icons'
import { useHttpAction } from '@/hooks/http'
import { toastError } from '@/lib/notifications'
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { api } from '@cv/convex/_generated/api'
import { EditorContent, useEditor } from '@tiptap/react'
import { useMutation, useQuery } from 'convex/react'
import { type Ref, useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'wouter'
import { BubbleMenu } from '../chat/messages/editor/menu/bubble-menu'
import { PageStatusDot } from './activity'
import { BlockGutter } from './block-gutter'
import { moveBlock } from './block-move'
import { DocumentChecklist } from './checklist'
import { BlockActions, Commands, type CommandSource, embed } from './commands'
import { DocumentDecorations, revealPassage } from './decorations'
import { DocumentContextMenu } from './document-context-menu'
import { useMedia } from './media'
import { DocumentIds, Embed, MediaPage } from './nodes'
import { Sharing } from './page-controls'
import { PageMenu } from './page-menu'
import { PageSettings } from './page-settings'
import { usePresence } from './presence'
import { type Details, type Page, pagePath } from './types'
import { useManuscript } from './use-manuscript'
import { useSaveBeforeSend } from './use-save'
import { Writing } from './writing'
import { capture, type Request } from './writing-preview'
import { useWritingSettings } from './writing-settings'

type Props = {
  ref?: Ref<() => Promise<void>>
  data: Details
  pages: Page[]
  current: Page
  toggle: (side: 'pages' | 'agent') => void
}
export default function Manuscript({ current, pages, data, toggle, ref }: Props) {
  const documentId = current._id
  const writing = useWritingSettings(current, pages)
  const update = useMutation(api.documents.update)
  const { call: upload } = useHttpAction<FormData, { source: string }>(
    '/io/document?page=' + documentId,
  )
  const file = useRef<HTMLInputElement>(null)
  const mode = useRef<'media' | 'cover' | 'markdown'>('media')
  const scroll = useRef<HTMLDivElement>(null)
  const [request, setRequest] = useState<Request>()
  const [menu, setMenu] = useState<CommandSource>(null)
  const [contextOpen, setContextOpen] = useState(false)
  const [jump, setJump] = useState(location.hash.slice(1))
  const [selectAll, selectWhole] = useState(false)
  const [exporting, setExporting] = useState(false)
  const close = useCallback(() => setRequest(undefined), [])
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [
      ...editorKit({
        tables: true,
        math: 'single',
        sourceLinks: true,
        trailingLines: false,
        paragraphBlocks: true,
        placeholder: 'Write something or type / for commands…',
      }),
      Embed,
      DocumentIds,
      DocumentDecorations,
      DocumentChecklist,
    ],
    editorProps: { attributes: { 'data-slot': 'editor', 'aria-label': 'Document body' } },
  })
  const sync = useManuscript({
    editor,
    data,
    scroll,
    pinned: !!request || exporting || !!jump || selectAll || contextOpen || !!menu,
  })
  const { allLoaded, loadAll, locate, active, status } = sync
  useSaveBeforeSend(ref, sync.prepareWriting)
  const index = useQuery(api.documents.locate, jump ? { documentId, uid: jump } : 'skip')
  const cover = useMedia(documentId, current.cover ?? '')
  const parent = pages.find(page => page._id === current.parentId)
  const words = data.chunks.reduce((count, chunk) => count + chunk.words, 0)

  useEffect(() => {
    if (!editor || !selectAll || status !== 'Saved') return
    if (!allLoaded) {
      loadAll()
      return
    }
    editor.commands.selectAll()
    queueMicrotask(() => selectWhole(false))
  }, [editor, selectAll, allLoaded, loadAll, status])

  function write(continuation = false) {
    if (!editor || request) return
    try {
      setRequest(capture(editor, continuation))
    } catch (error) {
      toastError(error, 'Choose a shorter passage')
    }
  }
  useEffect(() => {
    function seek() {
      setJump(location.hash.slice(1))
    }
    window.addEventListener('hashchange', seek)
    return () => window.removeEventListener('hashchange', seek)
  }, [])
  useEffect(() => {
    if (!editor || (!jump && !exporting)) return
    if (status !== 'Saved') return
    if (exporting && !allLoaded) {
      loadAll()
      return
    }
    if (jump) {
      if (index === undefined) return
      if (index !== null && (index < active.start || index >= active.end)) {
        locate(index)
        return
      }
      revealPassage(editor, jump)
      queueMicrotask(() => setJump(''))
    }
    if (exporting) {
      const text = serializeDocumentToMarkdown(editor)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
      link.download = current.title + '.md'
      link.click()
      URL.revokeObjectURL(link.href)
      queueMicrotask(() => setExporting(false))
    }
  }, [
    editor,
    jump,
    exporting,
    allLoaded,
    loadAll,
    active,
    index,
    locate,
    status,
    current.title,
  ])
  usePresence(editor, data)

  function pick(type: typeof mode.current) {
    mode.current = type
    if (file.current) {
      file.current.accept = type === 'cover'
        ? 'image/*'
        : type === 'markdown'
        ? '.md,.markdown,.txt'
        : '*/*'
      file.current.click()
    }
  }
  async function insertFile(blob: File) {
    if (!editor) return
    try {
      if (mode.current === 'markdown') {
        const text = await blob.text()
        editor.chain().focus().insertContent(text, { contentType: 'markdown' }).run()
        return
      }
      const form = new FormData()
      form.set('name', blob.name)
      form.set('file', blob)
      const result = await upload(form)
      if (!result) return
      const { source } = result
      if (mode.current === 'cover') await update({ documentId, cover: source })
      else embed(editor, blob.type.split('/')[0], source, blob.name)
    } catch (error) {
      toastError(error, 'Could not insert file')
    }
  }

  return (
    <section
      className='relative flex min-w-0 flex-1 flex-col'
      onKeyDown={e => {
        if (!editor?.isFocused || e.nativeEvent.isComposing) return
        if (e.altKey && e.shiftKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault()
          moveBlock(editor, e.key === 'ArrowUp' ? -1 : 1)
        }
      }}
      onKeyDownCapture={e => {
        if (e.nativeEvent.isComposing) return
        if (
          editor?.isFocused && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a'
          && !allLoaded
        ) {
          e.preventDefault()
          e.stopPropagation()
          selectWhole(true)
          return
        }
        if (
          e.key === '/' && !request && editor?.isFocused
          && editor.state.selection.$from.parentOffset === 0 && !e.nativeEvent.isComposing
        ) {
          e.preventDefault()
          setMenu('cursor')
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && editor?.isFocused) {
          e.preventDefault()
          e.stopPropagation()
          write(true)
        }
      }}
    >
      <header className='flex items-center gap-1 px-2 py-4 text-base sm:gap-2 sm:px-4'>
        <RippleButton
          variant='stealth'
          size='icon-sm'
          aria-label='Toggle pages'
          onClick={() => toggle('pages')}
        >
          <PanelLeftIcon />
        </RippleButton>
        <div className='flex-1 truncate'>
          {parent && (
            <Link className='text-muted-foreground' href={pagePath(parent._id)}>
              {parent.label || parent.title} /{' '}
            </Link>
          )}
          {current.icon && current.icon + ' '}
          {current.label || current.title}
        </div>
        <Sharing data={data} current={current} />
        <PageMenu page={current} />
        <PageSettings
          data={data}
          current={current}
          cover={cover}
          writing={writing}
          pick={pick}
          exportMarkdown={() => setExporting(true)}
          saved={status === 'Saved'}
        />
        <NotificationInboxButton className='size-8 shrink-0' side='bottom' />
        <RippleButton
          variant='stealth'
          size='icon-sm'
          aria-label='Toggle agent'
          onClick={() => toggle('agent')}
        >
          <PanelRightIcon />
          <PageStatusDot page={current} className='absolute top-0.5 right-0.5' />
        </RippleButton>
      </header>
      <input
        hidden
        ref={file}
        type='file'
        onChange={event => {
          const item = event.target.files?.[0]
          if (item) void insertFile(item)
          event.target.value = ''
        }}
      />
      <div
        ref={scroll}
        className='min-h-0 flex-1 overflow-auto'
        onScroll={() => {
          if (menu === 'cursor') setMenu(null)
        }}
      >
        <div className='doc-body'>
          {cover && (
            <img
              src={cover}
              alt=''
              className='mb-7 aspect-[2.85] w-full rounded-2xl object-cover'
            />
          )}
          {current.label && <p className='text-muted-foreground mb-2'>{current.label}</p>}
          <input
            key={current.title}
            defaultValue={current.title}
            aria-label='Document title'
            className='mb-6 w-full bg-transparent text-3xl font-semibold outline-none lg:text-4xl'
            onFocus={event => {
              if (current.title === 'Untitled') {
                event.target.select()
              }
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') editor?.commands.focus()
            }}
            onBlur={event => {
              if (event.target.value !== current.title) {
                void update({ documentId, title: event.target.value })
              }
            }}
          />
          <div style={{ height: sync.top }} />
          <DocumentContextMenu
            editor={editor}
            documentId={documentId}
            write={request ? undefined : write}
            selectAll={() => selectWhole(true)}
            onOpenChange={open => {
              setContextOpen(open)
              if (open) setMenu(null)
            }}
          >
            <BlockGutter editor={editor}>
              <MediaPage value={documentId}>
                <BubbleMenu
                  editor={editor ?? undefined}
                  disabled={!editor || !!menu || contextOpen || !!request}
                  onReword={() => write()}
                  extraActions={editor && (
                    <BlockActions
                      key='block'
                      editor={editor}
                      more={() => setMenu('cursor')}
                    />
                  )}
                >
                  <EditorContent editor={editor} />
                </BubbleMenu>
              </MediaPage>
            </BlockGutter>
            {editor && request && (
              <Writing
                editor={editor}
                contextOpen={contextOpen}
                request={request}
                writing={writing}
                prepare={sync.prepareWriting}
                documentId={documentId}
                close={close}
              />
            )}
          </DocumentContextMenu>
          <div style={{ height: sync.bottom }} />
        </div>
      </div>
      <footer className='text-muted-foreground flex items-center gap-3 px-6 py-3 text-xs'>
        {editor && (
          <Commands
            editor={editor}
            documentId={documentId}
            write={request ? undefined : write}
            upload={() => pick('media')}
            source={menu}
            setSource={setMenu}
          />
        )}
        {words.toLocaleString()} words · {sync.status}
        {sync.conflict && (
          <>
            <button onClick={() => sync.recover(false)}>Load latest</button>
            <button
              onClick={() => {
                if (confirm('Replace conflicting edits with your local draft?')) {
                  sync.recover(true)
                }
              }}
            >
              Use local draft
            </button>
          </>
        )}
      </footer>
    </section>
  )
}
