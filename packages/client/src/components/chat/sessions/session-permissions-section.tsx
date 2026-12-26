import { Dialog, RippleButton, Sidebar, TrashButton } from '@/components/ui'
import { FolderIcon, GlobeIcon, TerminalIcon } from '@/components/ui/icons'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { RevokeSessionApprovalArgs } from '@cv/convex/validators/approvals'
import { localSiteDescription, localTarget } from '@cv/core/browser'
import { useAction, useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { type ReactNode, useState } from 'react'

type PermissionListProps = {
  sessionId: Id<'sessions'>
  kind: 'commands' | 'paths' | 'sites'
}

type ApprovalList = RevokeSessionApprovalArgs['list']
type RevokeApproval = (list: ApprovalList, value: string) => Promise<unknown>

type PermissionEntry = {
  value: string
  text?: string
  description?: string
}

export function SessionPermissionsSection(
  { sessionId }: Pick<PermissionListProps, 'sessionId'>,
) {
  return (
    <Sidebar.Section label='Permissions'>
      <Sidebar.Item className='gap-1 px-2'>
        <PermissionDialog sessionId={sessionId} kind='commands' />
        <PermissionDialog sessionId={sessionId} kind='paths' />
        <PermissionDialog sessionId={sessionId} kind='sites' />
        <ClearBrowser sessionId={sessionId} />
      </Sidebar.Item>
    </Sidebar.Section>
  )
}

function ClearBrowser({ sessionId }: Pick<PermissionListProps, 'sessionId'>) {
  const grant = useQuery(api.sessions.browserAccess, { sessionId })
  const clear = useAction(api.actions.sessions.clearBrowser)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!grant?.owner) return null

  async function confirm() {
    setBusy(true)
    try {
      await clear({ sessionId })
      setOpen(false)
    } catch (error) {
      toastError(error, 'Could not clear browser data')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={<RippleButton variant='stealth' className='w-full justify-start' />}
      >
        <GlobeIcon />Clear browser data
      </Dialog.Trigger>
      <Dialog.Content>
        <Dialog.Header>
          <Dialog.Title>Clear browser data?</Dialog.Title>
          <Dialog.Description>
            This closes all tabs and removes saved sign-ins and site data for everyone in
            this conversation. Site approvals stay in place.
          </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
          <RippleButton variant='stealth' onClick={() => setOpen(false)}>
            Cancel
          </RippleButton>
          <RippleButton variant='destructive' disabled={busy} onClick={confirm}>
            Clear data
          </RippleButton>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog>
  )
}

function PermissionDialog({ sessionId, kind }: PermissionListProps) {
  const { title, Icon, description } = {
    commands: {
      title: 'Allowed Commands',
      Icon: TerminalIcon,
      description: 'Shell permissions',
    },
    sites: {
      title: 'Allowed Sites',
      Icon: GlobeIcon,
      description: 'Browser permissions',
    },
    paths: {
      title: 'Allowed Paths',
      Icon: FolderIcon,
      description: 'File access permissions',
    },
  }[kind]

  return (
    <Dialog>
      <Dialog.Trigger
        render={<RippleButton variant='stealth' className='w-full justify-start' />}
      >
        <Icon />
        {title}
      </Dialog.Trigger>
      <Dialog.Content className='max-h-[80dvh] grid-rows-[auto_minmax(0,1fr)]'>
        <Dialog.Header className='pr-10'>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description className='text-muted-foreground'>
            {description} remembered for this session.
          </Dialog.Description>
        </Dialog.Header>
        <div className='min-h-0 overflow-y-auto'>
          <PermissionList sessionId={sessionId} kind={kind} />
        </div>
      </Dialog.Content>
    </Dialog>
  )
}

function PermissionList({ sessionId, kind }: PermissionListProps) {
  const permissions = useQuery(api.sessions.getPermissions, { sessionId })
  const revoke = useMutation(api.sessions.revokeApproval)

  const onRevoke: RevokeApproval | undefined = permissions?.canRevoke
    ? (list, value) => revoke({ sessionId, list, value })
    : undefined

  if (permissions === undefined) {
    return <PermissionStatus>Loading permissions…</PermissionStatus>
  }
  if (!permissions) {
    return <PermissionStatus>Permissions are unavailable.</PermissionStatus>
  }
  if (kind === 'sites') {
    return permissions.sites?.length
      ? (
        <PermissionValues
          list='sites'
          entries={permissions.sites.map(value => ({
            value,
            description: localTarget(new URL(value)) ? localSiteDescription : undefined,
          }))}
          onRevoke={onRevoke}
        />
      )
      : <PermissionStatus>No browser sites to manage.</PermissionStatus>
  }
  if (kind === 'paths') {
    return permissions.paths.length
      ? (
        <PermissionValues
          list='paths'
          entries={permissions.paths.map(value => ({ value }))}
          onRevoke={onRevoke}
        />
      )
      : <PermissionStatus>No paths have been allowed for this session.</PermissionStatus>
  }

  return <CommandPermissions permissions={permissions} onRevoke={onRevoke} />
}

type CommandPermissionsProps = {
  permissions: NonNullable<FunctionReturnType<typeof api.sessions.getPermissions>>
  onRevoke?: RevokeApproval
}

function CommandPermissions(
  { permissions, onRevoke }: CommandPermissionsProps,
) {
  const { commands, exactCommands } = permissions
  if (!commands.length && !exactCommands.length) {
    return (
      <PermissionStatus>No commands have been allowed for this session.</PermissionStatus>
    )
  }
  return (
    <div className='space-y-4'>
      {commands.length > 0 && (
        <section>
          <h3 className='mb-1 text-sm font-medium'>Command prefixes</h3>
          <PermissionValues
            list='shell'
            entries={commands.map(value => ({ value }))}
            onRevoke={onRevoke}
          />
        </section>
      )}
      {exactCommands.length > 0 && (
        <section>
          <h3 className='mb-1 text-sm font-medium'>Exact commands</h3>
          <PermissionValues
            list='shellExact'
            entries={exactCommands.map(({ key, details }) => ({
              value: key,
              text: details?.command,
              description: details?.shell
                ?? 'Command text unavailable. Approval fingerprint',
            }))}
            onRevoke={onRevoke}
          />
        </section>
      )}
    </div>
  )
}

type PermissionValuesProps = {
  list: ApprovalList
  entries: PermissionEntry[]
  onRevoke?: RevokeApproval
}

function PermissionValues({ list, entries, onRevoke }: PermissionValuesProps) {
  return (
    <ul className='divide-border divide-y rounded-md border'>
      {entries.map(entry => (
        <PermissionRow
          key={entry.value}
          entry={entry}
          onRevoke={onRevoke && (() => onRevoke(list, entry.value))}
        />
      ))}
    </ul>
  )
}

type PermissionRowProps = {
  entry: PermissionEntry
  onRevoke?: () => Promise<unknown>
}

function PermissionRow({ entry, onRevoke }: PermissionRowProps) {
  const [pending, setPending] = useState(false)
  const text = entry.text ?? entry.value

  async function remove() {
    setPending(true)
    try {
      await onRevoke?.()
    } catch (error) {
      toastError(error, 'Could not remove approval')
    } finally {
      setPending(false)
    }
  }

  return (
    <li className='flex items-center justify-between gap-2 px-3 py-1'>
      <div className='min-w-0 space-y-1 py-1'>
        {entry.description && (
          <p className='text-muted-foreground text-xs wrap-anywhere'>
            {entry.description}
          </p>
        )}
        <code className='block text-xs wrap-anywhere whitespace-pre-wrap'>{text}</code>
      </div>
      {onRevoke && (
        <TrashButton
          size='icon-sm'
          className='shrink-0'
          aria-label={`Remove approval for ${text}`}
          title='Remove approval'
          disabled={pending}
          onClick={() => void remove()}
        />
      )}
    </li>
  )
}

function PermissionStatus({ children }: { children: ReactNode }) {
  return <p role='status' className='text-muted-foreground text-sm'>{children}</p>
}
