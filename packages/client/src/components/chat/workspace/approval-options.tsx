import { Button } from '@/components/ui'
import { ChevronDownIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import type { ApprovalMenuOption } from '@/hooks/chat/tool-approval'

type ApprovalOptionsProps = {
  options: ApprovalMenuOption[]
  onSelect: (option: ApprovalMenuOption) => void
  onHighlight: () => void
  canHighlightOnPointer: () => boolean
}

export function ApprovalOptions(
  { options, onSelect, onHighlight, canHighlightOnPointer }: ApprovalOptionsProps,
) {
  const sharedValues = getSharedValues(options)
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
            className='h-10 rounded-lg rounded-l-none px-3 focus-visible:ring-inset'
          />
        }
      >
        <span className='hidden @3xs/approval-actions:inline'>More</span>
        <ChevronDownIcon className='size-3.5' aria-hidden='true' />
      </Popover.Trigger>
      <Popover.Content align='end' sideOffset={8} className='w-80'>
        <div className='max-h-40 min-h-0 space-y-2 overflow-y-auto px-1 text-xs'>
          {options.map(({ label, details }) => (
            <section key={label} className='space-y-1'>
              {options.length > 1 && !sharedValues && (
                <h3 className='font-medium'>{label}</h3>
              )}
              {details.description && (
                <p className='text-muted-foreground'>{details.description}</p>
              )}
              {!sharedValues && <GrantValues values={details.values} />}
            </section>
          ))}
          {sharedValues && <GrantValues values={sharedValues} />}
        </div>
        <div className='grid gap-1'>
          {options.map(option => (
            <Popover.Close
              key={option.label}
              onClick={() => onSelect(option)}
              render={
                <Button
                  variant='stealth'
                  size='sm'
                  className='justify-start rounded-md'
                />
              }
            >
              {option.label}
            </Popover.Close>
          ))}
        </div>
      </Popover.Content>
    </Popover>
  )
}

function getSharedValues(options: ApprovalMenuOption[]) {
  const values = options[0]?.details.values
  if (!values?.length || options.length < 2) return
  const shared = options.every(({ details }) =>
    details.values?.length === values.length
    && values.every((value, i) => value === details.values?.[i])
  )
  if (shared) return values
}

function GrantValues({ values }: { values?: string[] }) {
  if (!values?.length) return null
  return (
    <ul className='bg-background/80 border-border/70 rounded-lg border px-2 py-1.5'>
      {values.map((value, index) => (
        <li key={value} className='inline'>
          {index > 0 && ', '}
          <code className='font-mono break-all whitespace-pre-wrap'>{value}</code>
        </li>
      ))}
    </ul>
  )
}
