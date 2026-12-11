import { cn } from '@/lib/utils'
import { mergeProps } from '@base-ui/react'
import { CircleHelpIcon } from '@/components/ui/icons'
import * as React from 'react'

import { Dialog } from './dialog'
import { Label } from './label'
import { Popover } from './popover'

type HelpButtonProps = {
  children: React.ReactNode
  title?: React.ReactNode
  trigger?: React.ReactElement
  triggerLabel?: string
  contentProps?: React.ComponentProps<typeof Popover.Content>
}

export function HelpButton({
  children,
  title,
  triggerLabel = 'More information',
  trigger = <HelpTrigger aria-label={triggerLabel} />,
  contentProps,
}: HelpButtonProps) {
  return (
    <Popover>
      <Popover.Trigger render={trigger} />
      <Popover.Content
        {...contentProps}
        className={cn(
          'w-[calc(100dvw-2rem)] max-w-sm',
          contentProps?.className,
        )}
      >
        {title && (
          <Popover.Title className="font-semibold">{title}</Popover.Title>
        )}
        {children}
      </Popover.Content>
    </Popover>
  )
}

export function HelpDialogButton({
  children,
  title,
  triggerLabel = 'More information',
}: {
  children: React.ReactNode
  title?: React.ReactNode
  triggerLabel?: string
}) {
  return (
    <Dialog>
      <Dialog.Trigger render={<HelpTrigger aria-label={triggerLabel} />} />
      <Dialog.Content className="flex max-h-[calc(100svh-4rem)] flex-col sm:max-w-2xl">
        {title && (
          <Dialog.Header>
            <Dialog.Title>{title}</Dialog.Title>
          </Dialog.Header>
        )}
        <div className="h-full flex-1 overflow-y-auto pe-3">{children}</div>
      </Dialog.Content>
    </Dialog>
  )
}

export function HelpDialogLabel({
  children,
  help,
  title,
  ...props
}: {
  children: React.ReactNode
  help?: React.ReactNode
  title?: React.ReactNode
} & React.ComponentProps<typeof Label>) {
  if (!help) return <Label {...props}>{children}</Label>

  return (
    <div className="flex items-center gap-1.5">
      <Label {...props}>{children}</Label>
      <HelpDialogButton title={title}>{help}</HelpDialogButton>
    </div>
  )
}

export function HelpPopoverLabel({
  children,
  help,
  className,
  ...props
}: {
  children: React.ReactNode
  help?: React.ReactNode
  variant?: 'default' | 'settings'
} & React.ComponentProps<typeof Label>) {
  if (!help)
    return (
      <Label className={className} {...props}>
        {children}
      </Label>
    )

  return (
    <div
      data-slot="help-label"
      className={cn('flex items-center gap-1.5', className)}
    >
      <Label className="min-w-0" {...props}>
        {children}
      </Label>
      <HelpButton>{help}</HelpButton>
    </div>
  )
}

function HelpTrigger(props: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className="text-muted-foreground hover:text-foreground focus-visible:border-ring pointer-events-auto flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-transparent transition-colors outline-none"
      {...mergeProps(
        { onClick: (e: React.SyntheticEvent) => e.stopPropagation() },
        props,
      )}
    >
      <CircleHelpIcon className="size-4" />
    </button>
  )
}
