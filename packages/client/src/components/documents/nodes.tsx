import { VisualizeFrame } from '@/components/ui/visualize-frame'
import { APP_ID } from '@cv/core/const'
import { visualizeInput } from '@cv/core/types/visualize'
import { generateId } from '@cv/core/utils/id'
import { Extension, Node as TiptapNode } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { type NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react'
import { createContext, useContext } from 'react'

import { useMedia } from './media'
import type { PageId } from './types'

export const MediaPage = createContext<PageId | undefined>(undefined)

function EmbedView({ node, updateAttributes, selected }: NodeViewProps) {
  const { kind, source, title } = node.attrs
  const url = useMedia(useContext(MediaPage), String(source))
  const widget = kind === 'widget' && visualizeInput.safeParse({ title, html: source })
  return (
    <NodeViewWrapper className='my-4' contentEditable={false}>
      <figure className={selected ? 'outline-primary rounded-xl outline-2' : ''}>
        {widget
          ? widget.success
            ? <VisualizeFrame {...widget.data} />
            : <p>Invalid visualization</p>
          : !url
          ? <p>Media unavailable</p>
          : kind === 'image'
          ? <img src={url} alt={title} className='max-h-96 rounded-xl' loading='lazy' />
          : kind === 'audio'
          ? <audio controls src={url} />
          : kind === 'video'
          ? <video controls src={url} className='max-h-96' />
          : <a href={url} target='_blank' rel='noreferrer' download={title}>{title}</a>}
        <figcaption className='text-muted-foreground text-sm'>
          <input
            aria-label='Caption'
            placeholder='Add caption'
            key={title}
            defaultValue={title}
            onBlur={event => {
              const next = event.target.value
              if (
                kind === 'widget'
                && !visualizeInput.safeParse({ title: next, html: source }).success
              ) {
                event.target.value = title
                return
              }
              if (next !== title) updateAttributes({ title: next })
            }}
          />
          <button
            type='button'
            onClick={() => {
              const next = prompt(widget ? 'Widget HTML' : 'Media URL', source)
              if (!next) return
              if (
                kind === 'widget'
                  ? !visualizeInput.safeParse({ title, html: next }).success
                  : !/^https?:\/\//i.test(next)
              ) return
              updateAttributes({ source: next })
            }}
          >
            Edit source
          </button>
        </figcaption>
      </figure>
    </NodeViewWrapper>
  )
}

export const Embed = TiptapNode.create({
  name: 'documentEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({
    kind: { default: 'file' },
    title: { default: '' },
    source: { default: '' },
  }),
  renderHTML: () => ['figure', { 'data-document-embed': '' }],
  addNodeView: () => ReactNodeViewRenderer(EmbedView),
  renderMarkdown(node) {
    const { title, source, kind } = node.attrs ?? {}
    if (kind === 'widget') {
      return `\n~~~${APP_ID}-widget\n` + JSON.stringify({ title, source }) + '\n~~~\n'
    }
    return (kind === 'image' ? '!' : '') + '[' + title + '](' + source + ')'
  },
})

const blockTypes = [
  'paragraph',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'heading',
  'codeBlock',
  'horizontalRule',
  'table',
  'documentEmbed',
]

export const DocumentIds = Extension.create({
  name: 'documentIds',
  addGlobalAttributes: () => [{
    types: blockTypes,
    attributes: { uid: { default: null, rendered: false } },
  }],
  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction(transactions, _old, state) {
        if (!transactions.some(tr => tr.docChanged)) return null
        const seen = new Set<string>()
        const tr = state.tr
        state.doc.descendants((node, pos) => {
          if (!blockTypes.includes(node.type.name)) return
          let uid = node.attrs.uid
          if (!uid || seen.has(uid)) {
            uid = generateId()
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, uid })
          }
          seen.add(uid)
        })
        return tr.docChanged ? tr : null
      },
    })]
  },
})
