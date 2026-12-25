import { Command } from '@/components/ui/command'
import { ArrowDownIcon, ArrowUpIcon, CodeIcon, CodeXmlIcon, EllipsisIcon, ExternalLinkIcon, FileTextIcon, HeadingIcon, type IconComponent, LinkIcon, ListChecksIcon, ListIcon, ListOrderedIcon, MathIcon, PaperclipIcon, PencilLineIcon, PlusIcon, QuoteIcon, SparklesIcon, SquareTerminalIcon, TableIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'
import { visualizeInput } from '@cv/core/types/visualize'
import type { Editor } from '@tiptap/core'
import { useMemo, useState } from 'react'
import { MenuButton } from '../chat/messages/editor/menu/menu-button'
import { moveBlock } from './block-move'
import { uncheckedTask } from './checklist'
import { InsertForm, type InsertKind, type InsertValues } from './insert-form'
import { type PageId, pagePath } from './types'

export function embed(editor: Editor, kind: string, source: string, title: string) {
  if (kind === 'widget' && !visualizeInput.safeParse({ title, html: source }).success) {
    toastError(undefined, 'Use a title and up to 64 KiB of HTML')
    return false
  }
  if (kind !== 'widget' && !/^(https?:\/\/|asset:)/i.test(source)) {
    toastError(undefined, 'Use an HTTP or HTTPS media link')
    return false
  }
  if (!['widget', 'image', 'video', 'audio', 'file'].includes(kind)) kind = 'file'
  return editor.chain().focus().insertContent({
    type: 'documentEmbed',
    attrs: { kind, source, title },
  }).run()
}

export function copyReference(editor: Editor, id: PageId) {
  const { $from } = editor.state.selection
  const block = $from.depth ? $from.node(1) : $from.nodeAfter
  if (!block?.attrs.uid) return
  return writeClipboardText(location.origin + pagePath(id) + '#' + block.attrs.uid)
    .catch(error => toastError(error, 'Could not copy block link'))
}

export type CommandSource = 'footer' | 'cursor' | null

type Props = {
  editor: Editor
  documentId: PageId
  write?: (continuation?: boolean) => void
  upload: () => void
  source: CommandSource
  setSource: (source: CommandSource) => void
}

type Action = {
  label: string
  icon: IconComponent
  shortcut?: string
} & ({ run: () => void } | { form: InsertKind })

function blockCommands(editor: Editor): Action[] {
  return [
    {
      label: 'Heading',
      icon: HeadingIcon,
      run: () => editor.commands.toggleHeading({ level: 2 }),
    },
    {
      label: 'Checklist item',
      icon: ListChecksIcon,
      run: () => editor.commands.insertContent(uncheckedTask),
    },
    {
      label: 'Bullet list',
      icon: ListIcon,
      run: () => editor.commands.toggleBulletList(),
    },
    {
      label: 'Numbered list',
      icon: ListOrderedIcon,
      run: () => editor.commands.toggleOrderedList(),
    },
    { label: 'Quote', icon: QuoteIcon, run: () => editor.commands.toggleBlockquote() },
    { label: 'Code', icon: CodeIcon, run: () => editor.commands.toggleCodeBlock() },
    {
      label: 'Math',
      icon: MathIcon,
      run: () => editor.commands.insertContent('$x^2$', { contentType: 'markdown' }),
    },
    {
      label: 'Table',
      icon: TableIcon,
      run: () => editor.commands.insertTable({ rows: 3, cols: 3 }),
    },
  ]
}

function commandGroups({ editor, documentId, upload, write }: Props) {
  const groups: Record<string, Action[]> = {}
  if (write) {
    const shortcut = /mac/i.test(navigator.platform) ? '⌘ Enter' : 'Ctrl Enter'
    const empty = editor.state.selection.empty
    groups.Writing = empty
      ? [
        { label: 'Continue', icon: SparklesIcon, shortcut, run: () => write(true) },
        { label: 'Generate text', icon: PencilLineIcon, run: () => write() },
      ]
      : [{ label: 'Reword', icon: SparklesIcon, run: () => write() }]
  }
  groups.Blocks = blockCommands(editor)
  groups['Media and links'] = [
    { label: 'Upload media or file', icon: PaperclipIcon, run: upload },
    { label: 'External media', icon: ExternalLinkIcon, form: 'media' },
    { label: 'HTML', icon: CodeXmlIcon, form: 'html' },
    { label: 'Interactive widget', icon: SquareTerminalIcon, form: 'widget' },
    { label: 'Page link', icon: FileTextIcon, form: 'link' },
  ]
  groups.Organize = [
    {
      label: 'Copy block link',
      icon: LinkIcon,
      run: () => void copyReference(editor, documentId),
    },
    { label: 'Move up', icon: ArrowUpIcon, run: () => moveBlock(editor, -1) },
    { label: 'Move down', icon: ArrowDownIcon, run: () => moveBlock(editor, 1) },
  ]
  return groups
}

type PickerProps = {
  groups: ReturnType<typeof commandGroups>
  choose: (action: Action) => void
}

function CommandPicker({ groups, choose }: PickerProps) {
  return (
    <Command loop label='Insert block' className='h-auto min-h-0'>
      <Command.CommandInput autoFocus placeholder='Search commands…' />
      <Command.CommandList className='max-h-80 overscroll-contain'>
        <Command.CommandEmpty>No matching commands</Command.CommandEmpty>
        {Object.entries(groups).map(([name, items]) => (
          <Command.CommandGroup key={name} heading={name}>
            {items.map(item => (
              <Command.CommandItem
                key={item.label}
                value={item.label}
                onSelect={() => choose(item)}
              >
                <item.icon />
                {item.label}
                {item.shortcut && (
                  <Command.CommandShortcut>{item.shortcut}</Command.CommandShortcut>
                )}
              </Command.CommandItem>
            ))}
          </Command.CommandGroup>
        ))}
      </Command.CommandList>
    </Command>
  )
}

function insertBlock(editor: Editor, { kind, title, source }: InsertValues) {
  if (kind !== 'html' && kind !== 'link') return embed(editor, kind, source, title)
  const content = kind === 'link'
    ? '[' + (title || 'Document') + '](' + source + ')'
    : source
  return editor.chain().focus().insertContent(content, { contentType: 'markdown' }).run()
}

export function Commands(props: Props) {
  const { editor, source, setSource } = props
  const [form, setForm] = useState<InsertKind>()
  const caret = useMemo(() => ({
    getBoundingClientRect() {
      const { view, state } = editor
      const { left, top, bottom } = view.coordsAtPos(state.selection.from)
      return new DOMRect(left, top, 1, bottom - top)
    },
  }), [editor])
  function choose(action: Action) {
    if ('form' in action) return setForm(action.form)
    setSource(null)
    editor.view.focus()
    action.run()
  }

  return (
    <Popover
      open={!!source}
      onOpenChange={(open, details) => {
        if (details.reason === 'escape-key') editor.commands.focus()
        setSource(open ? 'footer' : null)
      }}
      onOpenChangeComplete={open => {
        if (!open) setForm(undefined)
      }}
    >
      <Popover.Trigger
        render={
          <RippleButton size='icon-sm' variant='stealth' aria-label='Insert block' />
        }
        disabled={!editor.isEditable}
      >
        <PlusIcon />
      </Popover.Trigger>
      <Popover.Content
        anchor={source === 'cursor' ? caret : undefined}
        align='start'
        side={source === 'cursor' ? 'bottom' : 'top'}
        sideOffset={8}
        finalFocus={false}
        className='max-h-(--available-height) w-72 overflow-hidden rounded-xl p-0'
      >
        {form
          ? (
            <InsertForm
              kind={form}
              back={() => setForm(undefined)}
              insert={values => {
                if (insertBlock(editor, values)) setSource(null)
              }}
            />
          )
          : <CommandPicker groups={commandGroups(props)} choose={choose} />}
      </Popover.Content>
    </Popover>
  )
}

export function BlockActions({ editor, more }: { editor: Editor; more: () => void }) {
  return (
    <>
      <MenuButton
        tooltip='Link'
        aria-label='Link'
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          const href = prompt('URL')
          if (href) editor.chain().focus().setLink({ href }).run()
        }}
      >
        <LinkIcon />
      </MenuButton>
      <MenuButton
        tooltip='More'
        aria-label='More'
        onMouseDown={event => event.preventDefault()}
        onClick={more}
      >
        <EllipsisIcon />
      </MenuButton>
    </>
  )
}
