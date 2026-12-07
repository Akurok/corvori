import { McpRuntimes } from '@/components/chat/entities/user/mcp-runtimes'
import { Input, Label, RippleButton, SettingsSwitch, TrashButton } from '@/components/ui'
import { useToolkitBindings } from '@/hooks/chat/toolkit-bindings'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useState } from 'react'

import { ToolkitConnection } from './toolkit-connection'
import { ToolkitFeedback } from './toolkit-feedback'

type Server = NonNullable<
  ReturnType<typeof useToolkitBindings>['servers']
>[number]

type Control = Omit<ReturnType<typeof useToolkitBindings>, 'servers'>

type Props = { toolkitId: Id<'toolkits'>; ready: boolean }

export function ToolkitBindings({ toolkitId, ready }: Props) {
  const controls = useToolkitBindings(toolkitId)
  if (!controls.servers?.length) return null
  return (
    <div className='gap-3'>
      {controls.servers.map((server) => (
        <ServerBindings
          key={server._id}
          server={server}
          ready={ready}
          {...controls}
        />
      ))}
    </div>
  )
}

function ServerBindings({
  server,
  busy,
  feedback,
  save,
  test,
  ready,
}: Control & { server: Server; ready: boolean }) {
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const local = server.transport === 'stdio'

  async function handleAddEnv() {
    const saved = await save({
      serverId: server._id,
      enabled: server.enabled,
      ...(local
        ? { secretEnv: { [name.trim()]: value } }
        : { apiKey: value }),
    })
    if (saved) {
      setName('')
      setValue('')
    }
  }

  return (
    <section
      className='space-y-4 rounded-xl border p-3'
      aria-label={`${server.name} server settings`}
    >
      <div className='space-y-2'>
        <SettingsSwitch
          label={server.name}
          reserveActionSpace={false}
          checked={server.enabled}
          disabled={busy}
          onCheckedChange={(enabled) =>
            void save({ serverId: server._id, enabled })}
        />
        <ToolkitConnection
          server={server}
          disabled={busy || !ready || !server.enabled}
          onTest={() => void test(server._id)}
        />
        <McpRuntimes serverKey={server.serverKey} />
      </div>
      <div className='space-y-2'>
        <Label>Environment Variables</Label>
        <div className='grid grid-cols-2 gap-3'>
          {local && (
            <Input
              size='sm'
              aria-label={`${server.name} environment variable`}
              placeholder='Name'
              value={name}
              onValueChange={setName}
            />
          )}
          <Input
            size='sm'
            type='password'
            aria-label={`${server.name} credential value`}
            placeholder={local
              ? 'Value'
              : server.hasKey
              ? 'Bearer credential (already set)'
              : 'Bearer credential (optional)'}
            value={value}
            onValueChange={setValue}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleAddEnv()
            }}
          />
        </div>
        <RippleButton
          size='sm'
          variant='input'
          disabled={busy || !value || (local && !name.trim())}
          onClick={handleAddEnv}
        >
          Add
        </RippleButton>
        {local
          ? server.secretEnvNames.map((binding) => (
            <div
              key={binding}
              className='flex items-center justify-between text-xs'
            >
              <div>
                {binding}{' '}
                <span className='text-muted-foreground'>(value hidden)</span>
              </div>
              <TrashButton
                aria-label={`Remove ${binding} binding`}
                disabled={busy}
                onClick={() =>
                  void save({
                    serverId: server._id,
                    enabled: server.enabled,
                    secretEnv: { [binding]: '' },
                  })}
              />
            </div>
          ))
          : server.hasKey && (
            <TrashButton
              aria-label={`Remove ${server.name} bearer credential`}
              disabled={busy}
              onClick={() =>
                void save({
                  serverId: server._id,
                  enabled: server.enabled,
                  apiKey: '',
                })}
            />
          )}
      </div>
      <ToolkitFeedback
        feedback={feedback?.serverId === server._id ? feedback : undefined}
      />
    </section>
  )
}
