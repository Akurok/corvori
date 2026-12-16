import { BookmarkIcon, CheckIcon, ChevronDownIcon, FolderIcon, LockKeyholeIcon, MessagesSquareIcon, PlusIcon, TerminalIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import type { ApprovalMenuOption } from '@/hooks/chat/tool-approval'
import { APPROVAL_ACTION_LABELS } from '@cv/core/approval-presentation'
import { useState } from 'react'

type ApprovalOptionsProps = {
  options: ApprovalMenuOption[]
  requiredPaths: string[]
  shellPrefixes: string[]
  onSelect: (option: ApprovalMenuOption | undefined, prefixes: string[]) => void
  onHighlight: () => void
  canHighlightOnPointer: () => boolean
}

export function ApprovalOptions(
  { options, requiredPaths, shellPrefixes, onSelect, onHighlight, canHighlightOnPointer }:
    ApprovalOptionsProps,
) {
  const [selected, setSelected] = useState<string[]>([])

  function togglePrefix(prefix: string) {
    setSelected(current =>
      current.includes(prefix)
        ? current.filter(value => value !== prefix)
        : [...current, prefix]
    )
  }

  return (
    <Popover
      onOpenChange={open => {
        if (open) setSelected([])
      }}
    >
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
            className='h-10 rounded-lg rounded-l-none px-3 focus-visible:ring-inset'
          />
        }
      >
        <span className='hidden @3xs/approval-actions:inline'>More</span>
        <ChevronDownIcon className='size-3.5' aria-hidden='true' />
      </Popover.Trigger>
      <Popover.Content
        align='end'
        sideOffset={8}
        className='max-h-(--available-height) w-80 overflow-y-auto'
        onKeyDown={event => {
          // Keep the approval action list from handling keys inside the popup.
          if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
        }}
      >
        <PermissionChoices
          paths={requiredPaths}
          prefixes={shellPrefixes}
          options={options}
          selected={selected}
          onToggle={togglePrefix}
          onSelect={option => onSelect(option, selected)}
        />
      </Popover.Content>
    </Popover>
  )
}

type PermissionChoicesProps = {
  paths: string[]
  prefixes: string[]
  options: ApprovalMenuOption[]
  selected: string[]
  onToggle: (prefix: string) => void
  onSelect: (option?: ApprovalMenuOption) => void
}

function PermissionChoices({
  paths,
  prefixes,
  options,
  selected,
  onToggle,
  onSelect,
}: PermissionChoicesProps) {
  return (
    <>
      <Popover.Title className='px-2 pt-1 text-sm font-semibold'>
        Permissions
      </Popover.Title>
      <div className='grid min-h-0 gap-1.5 overflow-y-auto p-0.5'>
        {paths.map(path => <RequiredPath key={path} path={path} />)}
        {prefixes.map(prefix => (
          <PrefixButton
            key={prefix}
            prefix={prefix}
            selected={selected.includes(prefix)}
            onClick={() => onToggle(prefix)}
          />
        ))}
        <GrantDetails paths={paths} options={options} />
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

function RequiredPath({ path }: { path: string }) {
  return (
    <div className='flex min-w-0 items-center gap-2.5 px-2.5 py-2'>
      <FolderIcon className='text-muted-foreground size-4 shrink-0' />
      <span className='min-w-0 flex-1'>
        <code className='font-mono break-all'>{path}</code>
        <span className='text-muted-foreground block text-xs'>Read and edit files</span>
      </span>
      <span className='text-muted-foreground flex shrink-0 items-center gap-1 text-xs'>
        <LockKeyholeIcon className='size-3' />
        Required
      </span>
    </div>
  )
}

type PrefixButtonProps = { prefix: string; selected: boolean; onClick: () => void }

function PrefixButton({ prefix, selected, onClick }: PrefixButtonProps) {
  return (
    <RippleButton
      variant='stealth'
      size={null}
      aria-pressed={selected}
      aria-label={`Run ${prefix} outside the sandbox`}
      onClick={onClick}
      className='group bg-m3-surface-container border-border min-h-12 w-full justify-start gap-2.5 rounded-lg border px-2.5 py-2 text-left whitespace-normal aria-pressed:border-green-500/40 aria-pressed:bg-green-500/10 aria-pressed:hover:bg-green-500/15'
    >
      <TerminalIcon className='text-muted-foreground size-4' />
      <span className='min-w-0 flex-1'>
        <code className='font-mono font-medium break-all'>{prefix}</code>
        <span className='text-muted-foreground block text-xs'>
          Run outside the sandbox
        </span>
      </span>
      <span
        aria-hidden='true'
        className='bg-popover border-border flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-xs group-aria-pressed:border-transparent group-aria-pressed:bg-transparent group-aria-pressed:text-green-700 dark:group-aria-pressed:text-green-400'
      >
        {selected
          ? <CheckIcon className='size-3.5' />
          : <PlusIcon className='size-3.5' />}
        {selected ? 'Added' : 'Add'}
      </span>
    </RippleButton>
  )
}

type PermissionActionProps = { option?: ApprovalMenuOption; onSelect: () => void }

function PermissionAction({ option, onSelect }: PermissionActionProps) {
  const Icon = !option
    ? CheckIcon
    : option.memory.rememberAgent
    ? BookmarkIcon
    : MessagesSquareIcon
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

function GrantDetails({ paths, options }: Pick<PermissionChoicesProps, 'paths' | 'options'>) {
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
    <GrantGroup key={label} label={label} details={details} paths={paths} />
  ))
}

type GrantGroupProps = {
  label: string
  details: ApprovalMenuOption['details']
  paths: string[]
}

function GrantGroup({ label, details, paths }: GrantGroupProps) {
  const values = details.values?.filter(value => !paths.includes(value)) ?? []
  const description = paths.length ? '' : details.description
  if (!values.length && !description) return null
  return (
    <div className='space-y-1 px-2.5 py-1 text-xs'>
      {label && <h3 className='font-medium'>{label}</h3>}
      {description && <p className='text-muted-foreground'>{description}</p>}
      {!!values.length && (
        <ul className='bg-m3-surface-container border-border divide-border divide-y rounded-lg border'>
          {values.map(value => (
            <li key={value} className='px-2.5 py-2'>
              <code className='font-mono text-sm break-all whitespace-pre-wrap'>{value}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
