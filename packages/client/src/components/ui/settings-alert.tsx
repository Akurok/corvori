import { cn } from '@/lib/utils'

import { AlertMessage, type AlertMessageProps, type AlertMessageVariant } from './alert-message'
import { RippleButton, type RippleButtonProps } from './ripple-button'

export type SettingsAlertProps = AlertMessageProps & {
  /** Omits outer tab margins when placed inside an already-padded section. */
  inline?: boolean
}

export type SettingsAlertActionProps = Omit<RippleButtonProps, 'variant' | 'size'> & {
  variant?: AlertMessageVariant
}

/** Slimmer alert styled for settings panes and naturally stacked banners. */
function SettingsAlertRoot({
  inline = false,
  action,
  dismissible,
  onDismiss,
  className,
  contentClassName,
  childrenClassName,
  ...props
}: SettingsAlertProps) {
  return (
    <AlertMessage
      data-slot='settings-alert'
      action={action}
      dismissible={dismissible ?? Boolean(onDismiss)}
      onDismiss={onDismiss}
      className={cn(
        'shrink-0',
        !inline
          && 'mx-4 mt-4 [&+[data-slot=settings-alert]]:mt-2 [&+[data-slot=settings-list]]:mt-2',
        className,
      )}
      contentClassName={cn('gap-2.5 rounded-lg px-3 py-2', contentClassName)}
      childrenClassName={cn(
        'min-w-0 py-0 leading-snug',
        action && 'flex-initial',
        childrenClassName,
      )}
      {...props}
    />
  )
}

/** Compact inline action button sized for a SettingsAlert banner. */
function SettingsAlertAction({
  variant = 'warning',
  className,
  ...props
}: SettingsAlertActionProps) {
  return (
    <RippleButton
      type='button'
      variant='plain'
      size={null}
      className={cn(
        'h-6 rounded-md px-2.5 text-xs font-medium',
        variant === 'warning'
          ? 'bg-warning/15 text-warning hover:bg-warning/25'
          : 'bg-destructive/15 text-destructive hover:bg-destructive/25',
        className,
      )}
      {...props}
    />
  )
}

export const SettingsAlert = Object.assign(SettingsAlertRoot, {
  Action: SettingsAlertAction,
})
