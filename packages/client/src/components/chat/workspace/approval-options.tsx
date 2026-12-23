import { BookmarkIcon, CheckIcon, ChevronDownIcon, FolderIcon, type IconComponent, LockKeyholeIcon, MessageSquareIcon, TerminalIcon, WrenchIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import type { ApprovalMenuOption } from '@/hooks/chat/tool-approval'
import { APPROVAL_ACTION_LABELS } from '@cv/core/approval-presentation'
import type { KeyboardEvent } from 'react'

type ShellPermission = 'command' | 'host'

type ApprovalOptionsProps = {
  options: ApprovalMenuOption[]
  requiredPaths: string[]
  shellPermission?: ShellPermission
  onSelect: (option?: ApprovalMenuOption) => void
  onHighlight: () => void
  canHighlightOnPointer: () => boolean
}

export function ApprovalOptions(
  {
    options,
    requiredPaths,
    shellPermission,
    onSelect,
    onHighlight,
    canHighlightOnPointer,
  }: ApprovalOptionsProps,
) {
  return (
    <Popover>
      <Popover.Trigger
        aria-label='More approval options'
        onFocus={onHighlight}
        onKeyDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => {
          if (event.pointerType !== 'touch' && canHighlightOnPointer()) onHighlight()
        }}
        render={
          <RippleButton
            variant='plain'
            size={null}
            className='h-10 rounded-lg rounded-l-none px-3'
          />
        }
      >
        <span className='hidden @3xs/approval-actions:inline'>More</span>
        <ChevronDownIcon className='size-3.5' aria-hidden='true' />
      </Popover.Trigger>
      <Popover.Content
        align='end'
        sideOffset={8}
        className='max-h-(--available-height) w-88 gap-3 overflow-y-auto rounded-xl p-3'
        onKeyDown={handlePermissionKeyDown}
      >
        <PermissionChoices
          paths={requiredPaths}
          shellPermission={shellPermission}
          options={options}
          onSelect={onSelect}
        />
      </Popover.Content>
    </Popover>
  )
}

function handlePermissionKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === 'Escape' || event.key === 'Tab') return

  // Keep the approval action list from handling keys inside the popup.
  event.stopPropagation()
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  if (
    event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey
    || event.shiftKey
  ) return

  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button:not(:disabled, [aria-disabled="true"])',
    ),
  )
  if (!buttons.length) return

  event.preventDefault()
  const index = buttons.findIndex(button => button === event.target)
  const direction = event.key === 'ArrowDown' ? 1 : -1
  const next = index < 0
    ? (direction === 1 ? 0 : buttons.length - 1)
    : (index + direction + buttons.length) % buttons.length
  buttons[next]?.focus()
}

type PermissionChoicesProps = {
  paths: string[]
  shellPermission?: ShellPermission
  options: ApprovalMenuOption[]
  onSelect: (option?: ApprovalMenuOption) => void
}

function PermissionChoices({
  paths,
  shellPermission,
  options,
  onSelect,
}: PermissionChoicesProps) {
  return (
    <>
      <Popover.Title className='px-1 pt-0.5 text-sm font-semibold'>
        Permissions
      </Popover.Title>
      <div className='grid min-h-0 gap-2 overflow-y-auto p-0.5'>
        {paths.map(path => (
          <RequiredPermission
            key={path}
            value={path}
            icon={FolderIcon}
            description='Read and edit files'
          />
        ))}
        <GrantDetails paths={paths} options={options} shellPermission={shellPermission} />
      </div>
      <div className='border-border grid shrink-0 gap-0.5 border-t pt-2'>
        <PermissionAction onSelect={() => onSelect()} />
        {options.map(option => (
          <PermissionAction
            key={option.label}
            option={option}
            onSelect={() => onSelect(option)}
          />
        ))}
      </div>
    </>
  )
}

type PermissionSummaryProps = {
  value: string
  icon: IconComponent
  description: string
}

const permissionRow =
  'min-h-12 min-w-0 items-center gap-2.5 rounded-lg border px-2.5 py-2'

function PermissionSummary({ value, icon: Icon, description }: PermissionSummaryProps) {
  return (
    <>
      <Icon className='text-muted-foreground size-4 shrink-0' />
      <span className='min-w-0 flex-1'>
        <code className='font-mono break-all whitespace-pre-wrap'>{value}</code>
        {description && (
          <span className='text-muted-foreground block text-xs'>{description}</span>
        )}
      </span>
    </>
  )
}

function RequiredPermission(props: PermissionSummaryProps) {
  return (
    <div className={`${permissionRow} border-m3-primary/40 bg-m3-primary/10 flex`}>
      <PermissionSummary {...props} />
      <span className='text-m3-primary flex shrink-0 items-center gap-1 px-2 py-1 text-xs'>
        <LockKeyholeIcon className='size-3.5' />
        Required
      </span>
    </div>
  )
}

const outsideSandbox = 'Run outside the sandbox'

type PermissionActionProps = { option?: ApprovalMenuOption; onSelect: () => void }

function PermissionAction({ option, onSelect }: PermissionActionProps) {
  const Icon = !option
    ? CheckIcon
    : option.memory.rememberAgent
    ? BookmarkIcon
    : MessageSquareIcon
  return (
    <Popover.Close
      onClick={onSelect}
      render={
        <RippleButton
          variant={option ? 'stealth' : 'surface'}
          size={null}
          className='min-h-10 justify-start rounded-lg px-2.5 text-left'
        />
      }
    >
      <Icon className='text-muted-foreground size-4' />
      {option?.label ?? APPROVAL_ACTION_LABELS.once}
    </Popover.Close>
  )
}

function GrantDetails(
  { paths, options, shellPermission }: Pick<
    PermissionChoicesProps,
    'paths' | 'options' | 'shellPermission'
  >,
) {
  const first = options[0]?.details
  if (!first) return null
  const sharedValues = options.every(({ details }) =>
    (details.values?.length ?? 0) === (first.values?.length ?? 0)
    && (first.values?.every((value, i) => value === details.values?.[i]) ?? true)
  )
  const groups = sharedValues
    ? [{ label: '', details: first }]
    : options

  return groups.map(({ label, details }) => (
    <GrantGroup
      key={label}
      label={label}
      details={details}
      paths={paths}
      shellPermission={shellPermission}
    />
  ))
}

type GrantGroupProps = {
  label: string
  details: ApprovalMenuOption['details']
  paths: string[]
  shellPermission?: ShellPermission
}

function GrantGroup({ label, details, paths, shellPermission }: GrantGroupProps) {
  const values = details.values?.filter(value => !paths.includes(value)) ?? []
  if (!values.length) {
    return !paths.length && details.description
      ? <p className='text-muted-foreground px-2.5 py-1 text-xs'>{details.description}</p>
      : null
  }
  const description = shellPermission === 'host'
    ? outsideSandbox
    : shellPermission === 'command'
    ? 'Run shell command'
    : details.description
  return (
    <div className='grid gap-1'>
      {label && (
        <h3 className='text-muted-foreground px-2.5 text-xs font-medium'>{label}</h3>
      )}
      {values.map(value => (
        <RequiredPermission
          key={value}
          value={value}
          icon={shellPermission ? TerminalIcon : WrenchIcon}
          description={description}
        />
      ))}
    </div>
  )
}
