import { cn } from '@/lib/utils'
import { EditorContent } from '@tiptap/react'
import type { ComponentProps, ReactNode } from 'react'

export type EditorScrollAreaProps = ComponentProps<typeof EditorContent> & {
  toolbar: ReactNode
}

/** Shares the native scroll viewport between the sticky toolbar and TipTap. */
export function EditorScrollArea({
  className,
  toolbar,
  ...props
}: EditorScrollAreaProps) {
  return (
    <div
      data-slot="editor-scroll-area"
      className="flex min-h-0 flex-1 flex-col overflow-auto"
    >
      {toolbar}
      <EditorContent className={cn('grow', className)} {...props} />
    </div>
  )
}
