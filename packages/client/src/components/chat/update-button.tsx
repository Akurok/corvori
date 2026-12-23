import { ExternalLink, Popover, QuickTooltip, RippleButton, type RippleButtonProps } from '@/components/ui'
import { ArrowUpCircleIcon } from '@/components/ui/icons'
import { useUpdateCheck } from '@/hooks/chat/update'
import { cn } from '@/lib/utils'

export type UpdateButtonProps = RippleButtonProps & {
  side?: 'top' | 'right'
}

/** Notifies the user when an update is available. */
export function UpdateButton({
  side = 'top',
  className,
  ...props
}: UpdateButtonProps) {
  const { available, current, latest, notes, publishedAt, url } = useUpdateCheck()

  if (!available) return null

  return (
    <Popover>
      <QuickTooltip text={`Update to ${latest}`} side={side}>
        <Popover.Trigger
          render={
            <RippleButton
              {...props}
              variant='stealth'
              size='icon'
              aria-label={`Update to version ${latest}`}
              className={cn('text-m3-primary rounded-full', className)}
            />
          }
        >
          <ArrowUpCircleIcon />
        </Popover.Trigger>
      </QuickTooltip>

      <Popover.Content align='end' side={side}>
        <Popover.Header>
          <Popover.Title>Version {latest} is available</Popover.Title>
          <Popover.Description>
            You are on {current}
            {publishedAt && ` · released ${formatDate(publishedAt)}`}
          </Popover.Description>
        </Popover.Header>

        {notes && (
          <div className='max-h-56 overflow-y-auto text-xs whitespace-pre-wrap'>
            {notes.trim()}
          </div>
        )}

        {window.corvori
          ? (
            <RippleButton type='button' onClick={() => void window.corvori?.update()}>
              Review update
            </RippleButton>
          )
          : (
            <p className='text-muted-foreground text-xs'>
              Restart the app to install it.
            </p>
          )}

        {url && (
          <ExternalLink
            href={url}
            target='_blank'
            rel='noreferrer'
            className='text-xs'
          >
            View the full release
          </ExternalLink>
        )}
      </Popover.Content>
    </Popover>
  )
}

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
}
