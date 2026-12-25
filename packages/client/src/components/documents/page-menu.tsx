import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ContextMenu } from '@/components/ui/context-menu'
import { Dialog } from '@/components/ui/dialog'
import { DropdownMenu } from '@/components/ui/dropdown-menu'
import { ArchiveIcon, ArchiveRestoreIcon, CopyIcon, EllipsisIcon, LinkIcon, PaletteIcon, PencilIcon, TrashIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RippleButton } from '@/components/ui/ripple-button'
import { useAccountId } from '@/hooks/account-scope'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { useMutation } from 'convex/react'
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react'
import { useLocation } from 'wouter'
import { clearDrafts } from './draft'
import { type Page, pagePath } from './types'

type Action = 'title' | 'icon' | 'delete'
type MenuProps = { page: Page; children?: ReactNode }

export function PageMenu({ page, children }: MenuProps) {
  const [dialog, setDialog] = useState<Action>()
  const items = <PageActions page={page} open={setDialog} context={!!children} />
  return (
    <>
      {children
        ? (
          <ContextMenu>
            <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
            <ContextMenu.Content className='min-w-48'>{items}</ContextMenu.Content>
          </ContextMenu>
        )
        : (
          <DropdownMenu>
            <DropdownMenu.Trigger
              render={
                <RippleButton
                  variant='stealth'
                  size='icon-sm'
                  aria-label={'Options for ' + page.title}
                />
              }
            >
              <EllipsisIcon />
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align='end' className='min-w-48'>
              {items}
            </DropdownMenu.Content>
          </DropdownMenu>
        )}
      {dialog && (
        <PageDialog page={page} action={dialog} close={() => setDialog(undefined)} />
      )}
    </>
  )
}

type ActionProps = { page: Page; open: (action: Action) => void; context: boolean }

function PageActions({ page, open, context }: ActionProps) {
  const update = useMutation(api.documents.update)
  const duplicate = useMutation(api.documents.duplicate)
  const [, navigate] = useLocation()
  const documentId = page._id
  const Separator = context ? ContextMenu.Separator : DropdownMenu.Separator
  function item(label: string, icon: ReactNode, run: () => void, danger = false) {
    const props = {
      variant: danger ? 'destructive' as const : 'default' as const,
      children: <>{icon}{label}</>,
    }
    return context
      ? <ContextMenu.Item {...props} onSelect={run} />
      : <DropdownMenu.Item {...props} onClick={run} />
  }
  function archive() {
    void update({ documentId, archived: !page.archived })
      .catch(error => toastError(error, 'Could not update page'))
  }
  if (page.archived) {
    return page.owned && (
      <>
        {item('Restore', <ArchiveRestoreIcon />, archive)}
        <Separator />
        {item('Delete forever', <TrashIcon />, () => open('delete'), true)}
      </>
    )
  }
  return (
    <>
      {item('Rename', <PencilIcon />, () => open('title'))}
      {item('Change icon', <PaletteIcon />, () => open('icon'))}
      {item('Duplicate', <CopyIcon />, () => {
        void duplicate({ documentId }).then(id => navigate(pagePath(id)))
          .catch(error => toastError(error, 'Could not duplicate page'))
      })}
      {item('Copy link', <LinkIcon />, () => {
        void writeClipboardText(location.origin + pagePath(documentId))
          .catch(error => toastError(error, 'Could not copy page link'))
      })}
      {page.owned && (
        <>
          <Separator />
          {item('Archive', <ArchiveIcon />, archive)}
        </>
      )}
    </>
  )
}

type DialogProps = { page: Page; action: Action; close: () => void }

function PageDialog({ page, action, close }: DialogProps) {
  const account = useAccountId()
  const remove = useMutation(api.documents.deletePermanently)
  if (action !== 'delete') return <EditPage page={page} field={action} close={close} />
  return (
    <ConfirmDialog
      open
      onOpenChange={open => {
        if (!open) close()
      }}
      title='Delete page forever?'
      description={
        <span className='wrap-anywhere'>
          “{page.title}” and all its subpages, checkpoints and document chats will be
          permanently deleted for everyone. This cannot be undone.
        </span>
      }
      variant='destructive'
      confirmText='Delete forever'
      onConfirm={() => {
        void remove({ documentId: page._id }).then(
          ids =>
            clearDrafts(account, ids)
              .catch(error => toastError(error, 'Could not clear local drafts')),
          error => toastError(error, 'Could not delete page'),
        )
      }}
    />
  )
}

const presets = ['📄', '📚', '📝', '📌', '💡', '✅', '⭐', '🎯', '🗂️', '🔖', '🌿', '🌙']
type EditProps = { page: Page; field: 'title' | 'icon'; close: () => void }

function EditPage({ page, field, close }: EditProps) {
  const update = useMutation(api.documents.update)
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(page[field] ?? '')
  const [label, setLabel] = useState(page.label ?? '')
  const [saving, setSaving] = useState(false)
  const icon = field === 'icon'
  const trimmed = value.trim()
  const invalid = icon ? Array.from(trimmed).length > 12 : !trimmed

  async function save(event: FormEvent) {
    event.preventDefault()
    if (invalid || saving) return
    setSaving(true)
    try {
      const alias = !icon && page.label && label !== page.label
      await update({
        documentId: page._id,
        [field]: trimmed,
        ...(alias && { label: label.trim() }),
      })
      close()
    } catch (error) {
      toastError(error, 'Could not update page')
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) close()
      }}
    >
      <Dialog.Content className='max-w-sm' initialFocus={input}>
        <Dialog.Header>
          <Dialog.Title>{icon ? 'Change icon' : 'Rename page'}</Dialog.Title>
        </Dialog.Header>
        <form className='grid gap-4' onSubmit={save}>
          <div className='grid gap-2'>
            <Label htmlFor={id}>{icon ? 'Page icon' : 'Page title'}</Label>
            <Input
              id={id}
              ref={input}
              value={value}
              maxLength={icon ? undefined : 250}
              placeholder={icon ? 'Emoji or short text' : 'Page title'}
              onFocus={event => event.currentTarget.select()}
              onChange={event => setValue(event.target.value)}
              aria-invalid={invalid}
            />
            {icon && invalid && (
              <p className='text-destructive text-sm'>Use up to 12 characters.</p>
            )}
          </div>
          {!icon && page.label && (
            <div className='grid gap-2'>
              <Label htmlFor={id + '-label'}>Short title in navigation</Label>
              <Input
                id={id + '-label'}
                value={label}
                maxLength={120}
                placeholder={trimmed}
                onChange={event => setLabel(event.target.value)}
              />
            </div>
          )}
          {icon && (
            <div className='grid grid-cols-6 gap-1'>
              {presets.map(emoji => (
                <RippleButton
                  key={emoji}
                  type='button'
                  variant={value === emoji ? 'surface' : 'stealth'}
                  aria-pressed={value === emoji}
                  className='text-lg'
                  onClick={() => setValue(emoji)}
                >
                  {emoji}
                </RippleButton>
              ))}
            </div>
          )}
          <Dialog.Footer>
            {icon && (
              <RippleButton
                variant='stealth'
                type='button'
                className='mr-auto'
                disabled={!value}
                onClick={() => setValue('')}
              >
                Clear
              </RippleButton>
            )}
            <RippleButton variant='outline' type='button' onClick={close}>
              Cancel
            </RippleButton>
            <RippleButton disabled={invalid || saving} type='submit'>Save</RippleButton>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}
