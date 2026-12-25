import { ContextMenu, type ContextMenuOpenTarget } from '@/components/ui/context-menu'
import { CopyIcon, LinkIcon, PencilLineIcon, PlusIcon, SparklesIcon, TrashIcon } from '@/components/ui/icons'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'
import { MAX_REWORD_SELECTION_CHARS } from '@cv/core/reword'
import type { Editor, EditorEvents } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection, Selection } from '@tiptap/pm/state'
import { type ReactNode, useEffect, useState } from 'react'

import { resolveMessageTarget, TargetActions } from '../chat/messages/context-menu/target-actions'
import { copyEditorSlice } from '../chat/messages/editor/menu/editor-clipboard'
import { EditorClipboardItems, preserveEditorSelection } from '../chat/messages/editor/menu/editor-context-menu'
import { copyReference } from './commands'
import { positionOf } from './synchronization'
import type { PageId } from './types'

type Props = {
  editor: Editor | null
  documentId: PageId
  children: ReactNode
  write?: (continuation?: boolean) => void
  selectAll: () => void
  onOpenChange: (open: boolean) => void
}

function isField(target: EventTarget | null) {
  return target instanceof Element && target.closest(
    'textarea, input:not([type="checkbox"]), select, .document-writing-bar',
  )
}

/** Keep an existing range under the pointer. Otherwise target the clicked block. */
function selectAt(editor: Editor, { x, y, target }: ContextMenuOpenTarget) {
  const { doc, selection, tr } = editor.state
  const uid = target?.closest<HTMLElement>('[data-block-handle]')?.dataset.blockHandle
  const handle = uid && positionOf(doc, uid, 0)
  const hit = typeof handle === 'number'
    ? { pos: handle, inside: handle }
    : editor.view.posAtCoords({ left: x, top: y })
  if (!hit) return
  const { pos, inside } = hit
  if (!uid && !selection.empty && pos >= selection.from && pos <= selection.to) return

  const node = inside >= 0 && doc.nodeAt(inside)
  const next = node && node.isBlock && node.isAtom && NodeSelection.isSelectable(node)
    ? NodeSelection.create(doc, inside)
    : Selection.near(doc.resolve(pos))
  if (!selection.eq(next)) editor.view.dispatch(tr.setSelection(next))
}

function openContext(editor: Editor, point: ContextMenuOpenTarget) {
  if (!editor.isEditable || isField(point.target)) return
  const preview = point.target?.closest('.document-writing-preview')
  if (!preview) {
    selectAt(editor, point)
    editor.view.focus()
  }
  const { selection, doc } = editor.state
  return {
    selection,
    doc,
    preview: preview?.textContent,
    link: resolveMessageTarget(point.target),
  }
}

type MenuContext = NonNullable<ReturnType<typeof openContext>>

export function DocumentContextMenu(props: Props) {
  const { editor, children, onOpenChange } = props
  const [context, setContext] = useState<MenuContext>()

  // Drop the menu if typing or synchronization changes the captured target.
  useEffect(() => {
    if (!editor || !context) return
    function validate({ editor }: EditorEvents['transaction']) {
      const { selection, doc } = editor.state
      if (doc !== context?.doc || !selection.eq(context.selection)) setContext(undefined)
    }
    editor.on('transaction', validate)
    return () => {
      editor.off('transaction', validate)
    }
  }, [editor, context])

  return (
    <ContextMenu
      disabled={!editor}
      onOpen={point => {
        if (editor) setContext(openContext(editor, point))
      }}
      onOpenChange={open => {
        if (!open) setContext(undefined)
        onOpenChange(open)
      }}
    >
      <ContextMenu.Trigger
        onMouseDown={event => {
          if (!isField(event.target)) preserveEditorSelection(event)
        }}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Content>
        {context && editor && (
          <div role='none' onMouseDown={event => event.preventDefault()}>
            <DocumentItems {...props} editor={editor} context={context} />
          </div>
        )}
      </ContextMenu.Content>
    </ContextMenu>
  )
}

type ItemProps = Pick<Props, 'documentId' | 'write' | 'selectAll'> & {
  editor: Editor
  context: MenuContext
}

function WritingItems({ context, write }: Pick<ItemProps, 'context' | 'write'>) {
  const { selection, doc } = context
  if (!write || selection instanceof NodeSelection) return null
  const { from, to, empty } = selection
  if (to - from > MAX_REWORD_SELECTION_CHARS) return null
  if (!empty && !doc.textBetween(from, to).trim()) return null

  return (
    <>
      <ContextMenu.Item onSelect={() => write(empty)}>
        <SparklesIcon />
        {empty ? 'Continue' : 'Reword'}
      </ContextMenu.Item>
      {empty && (
        <ContextMenu.Item onSelect={() => write()}>
          <PencilLineIcon />Generate Text
        </ContextMenu.Item>
      )}
      <ContextMenu.Separator />
    </>
  )
}

function DocumentItems(props: ItemProps) {
  const { context, write } = props
  const { preview, link } = context
  if (preview != null) {
    return (
      <ContextMenu.Item
        onSelect={() =>
          void writeClipboardText(preview)
            .catch(error => toastError(error, 'Could not copy suggestion'))}
      >
        <CopyIcon />Copy Suggestion
      </ContextMenu.Item>
    )
  }
  return (
    <>
      {link && (
        <>
          <TargetActions target={link} />
          <ContextMenu.Separator />
        </>
      )}
      <WritingItems context={context} write={write} />
      <EditingItems {...props} />
    </>
  )
}

function EditingItems({ editor, context, documentId, selectAll }: ItemProps) {
  const { selection, doc } = context
  const block = selection.empty
    || (selection instanceof NodeSelection && !selection.$from.depth)
  const from = selection.$from.depth ? selection.$from.before(1) : selection.from
  const node = doc.nodeAt(from)
  const to = from + (node?.nodeSize ?? 0)

  return (
    <>
      <EditorClipboardItems
        editor={editor}
        onSelectAll={selectAll}
        emptySelection={node && (
          <ContextMenu.Item
            onSelect={() => void copyEditorSlice(editor, doc.slice(from, to))}
          >
            <CopyIcon />Copy Block
          </ContextMenu.Item>
        )}
      />
      {block && node && (
        <>
          <ContextMenu.Item onSelect={() => void copyReference(editor, documentId)}>
            <LinkIcon />Copy Block Link
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={() => {
              editor.view.dispatch(closeHistory(editor.state.tr).insert(to, node))
            }}
          >
            <PlusIcon />Duplicate Block
          </ContextMenu.Item>
        </>
      )}
      <ContextMenu.Separator />
      <ContextMenu.Item
        variant='destructive'
        onSelect={() => {
          const tr = closeHistory(editor.state.tr)
          editor.view.dispatch(block ? tr.delete(from, to) : tr.deleteSelection())
        }}
      >
        <TrashIcon />
        {block ? 'Delete Block' : 'Delete Selection'}
      </ContextMenu.Item>
    </>
  )
}
