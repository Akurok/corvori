import { RippleButton, SettingsCollapsible } from '@/components/ui'
import type { useToolkitBindings } from '@/hooks/chat/toolkit-bindings'

type Server = NonNullable<
  ReturnType<typeof useToolkitBindings>['servers']
>[number]
type Props = { server: Server; disabled: boolean; onTest: () => void }

function catalogStatus(server: Server) {
  const count = server.catalogCount
  if (count !== undefined) {
    return `${count} ${count === 1 ? 'tool' : 'tools'} discovered`
  }
  if (server.catalogError) {
    return undefined
  }
  if (server.requiresWorkspace) {
    return 'Discover tools from a chat with the required folders.'
  }
  return 'Catalog not yet discovered'
}

export function ToolkitConnection({ server, disabled, onTest }: Props) {
  const status = server.catalogChecking
    ? 'Testing connection…'
    : catalogStatus(server)
  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        {status && (
          <p
            role='status'
            className='text-muted-foreground min-w-0 flex-1 text-xs'
          >
            {status}
          </p>
        )}
        <RippleButton
          type='button'
          size='sm'
          variant='input'
          disabled={disabled || server.catalogChecking
            || server.requiresWorkspace}
          onClick={onTest}
        >
          Test connection
        </RippleButton>
      </div>
      {server.catalogError && (
        <p
          role='alert'
          className='text-destructive ml-1.5 text-xs wrap-break-word'
        >
          Connection check failed. {server.catalogError}
        </p>
      )}
      {server.catalogStartupStderr && (
        <SettingsCollapsible
          label='Error output'
          labelClassName='text-muted-foreground font-normal'
          triggerClassName='h-9'
          contentClassName='max-h-50 overflow-y-auto'
        >
          <pre className='text-muted-foreground text-xs'>
              {server.catalogStartupStderr}
          </pre>
        </SettingsCollapsible>
      )}
    </div>
  )
}
