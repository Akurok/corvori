import {
  type AgentFormValues,
  newAgentFormValues,
} from '@/components/chat/entities/agent/agent-form'
import { ModelOverrideSettings } from '@/components/chat/entities/agent/model-override-settings'
import { ProfileSettings } from '@/components/chat/entities/agent/profile-settings'
import { SubagentSettings } from '@/components/chat/entities/agent/subagent-settings'
import { ModelSettings } from '@/components/chat/entities/user/model-settings'
import type { SettingsFormValues } from '@/components/chat/entities/user/settings-schema'
import { defaultSettingsValues } from '@/components/chat/entities/user/user-settings-values'
import { ModelPicker } from '@/components/chat/models/model-picker'
import { PromptEditor } from '@/components/chat/prompts/prompt-editor'
import { ChatAgentPicker } from '@/components/chat/sessions/chat-agent-picker'
import { Input, RippleButton, SettingsList } from '@/components/ui'
import { Toaster } from '@/components/ui/sonner'
import '@/globals.css'
import { useAgentSettingsPersistence } from '@/hooks/chat/agent-settings-save'
import { ComposerPickerPreload } from '@/hooks/chat/picker-data'
import { useUserSettingsPersistence } from '@/hooks/chat/user-settings-persistence'
import { newPrompt } from '@/lib/chat/prompts'
import { providerForm } from '@/lib/provider-settings'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { listProviderIds } from '@cv/convex/model/provider/known'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import { ConvexProvider, useQuery } from 'convex/react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'

import {
  failProviderDiscovery,
  providerConnectionsClient,
} from './provider-connections-client'

export function ProviderConnectionsFixture() {
  const params = new URLSearchParams(location.search)
  const agentPrompt = params.get('agentPrompt')
  return (
    <ConvexProvider client={providerConnectionsClient}>
      <ConvexQueryCacheProvider>
        {agentPrompt !== null ? (
          <AgentPrompt content={agentPrompt} />
        ) : params.has('agentOverrides') ? (
          <AgentOverrides />
        ) : (
          <Settings />
        )}
      </ConvexQueryCacheProvider>
    </ConvexProvider>
  )
}

function AgentPrompt({ content }: { content: string }) {
  const [prompt, setPrompt] = useState(() => newPrompt({ content }))
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Edit agent prompt</button>
      <PromptEditor
        prompt={prompt}
        open={open}
        onOpenChange={setOpen}
        onSave={(saved) => setPrompt((current) => ({ ...current, ...saved }))}
      />
      <output aria-label="Saved agent prompt">{prompt.content}</output>
    </>
  )
}

function AgentOverrides() {
  const form = useForm<AgentFormValues>({ defaultValues: newAgentFormValues() })
  const agentId = 'inherited' as Id<'agents'>
  const persist = useAgentSettingsPersistence({
    agentId,
    newAgent: false,
    pendingAvatar: null,
    avatarCleared: false,
  })
  return (
    <main className="bg-background text-foreground min-h-screen p-8">
      <ComposerPickerPreload />
      <Toaster />
      <ChatAgentPicker />
      {new URLSearchParams(location.search).has('agentProfile') && (
        <form
          onSubmit={form.handleSubmit(async (values) => {
            await persist(values)
            form.reset({ ...values, categoryEdit: null })
          })}
        >
          <ProfileSettings
            agentId={agentId}
            loading={false}
            control={form.control}
            pendingAvatar={null}
            avatarCleared={false}
            onStageAvatar={() => {}}
            onClearAvatar={() => {}}
          />
          <RippleButton type="submit">Save agent settings</RippleButton>
          <RippleButton type="button" onClick={() => form.reset()}>
            Discard agent settings
          </RippleButton>
          <output aria-label="Agent settings draft dirty">
            {String(form.formState.isDirty)}
          </output>
        </form>
      )}
      <SettingsList>
        <ModelOverrideSettings control={form.control} />
      </SettingsList>
      <SubagentSettings control={form.control} taskEnabled />
    </main>
  )
}

function Settings() {
  const [saved, setSaved] = useState('')
  const [model, setModel] = useState('')
  const connections = useQuery(api.providers.list)
  const settings = useQuery(api.settings.get)
  const form = useForm<SettingsFormValues>({
    defaultValues: {
      ...defaultSettingsValues(),
      displayName: 'Unrelated settings',
    },
  })
  const persist = useUserSettingsPersistence({
    pendingAvatar: null,
    avatarCleared: false,
    setPendingAvatar: () => {},
    setAvatarCleared: () => {},
    form,
    draft: { clear() {} },
  })
  const name = useWatch({ control: form.control, name: 'displayName' })
  return (
    <main className="bg-background text-foreground min-h-screen p-4">
      <form
        onSubmit={form.handleSubmit(async (values) => {
          await persist(values)
          setSaved(values.displayName)
        })}
      >
        <Input
          aria-label="Unrelated setting"
          value={name}
          onChange={(event) => form.setValue('displayName', event.target.value)}
        />
        <ModelSettings form={form} providers={listProviderIds()} />
        <RippleButton type="submit">Save global settings</RippleButton>
        <RippleButton
          type="button"
          onClick={() =>
            form.reset({
              ...defaultSettingsValues(),
              titleModel: settings?.titleModel ?? null,
              titleSystemPrompt:
                settings?.titleSystemPrompt ??
                defaultSettingsValues().titleSystemPrompt,
              providers: (connections ?? []).map(providerForm),
            })
          }
        >
          Cancel settings
        </RippleButton>
      </form>
      <output aria-label="Global saved value">{saved}</output>
      <output aria-label="Saved title model">
        {settings?.titleModel ?? 'None'}
      </output>
      <output aria-label="Saved title prompt">
        {settings?.titleSystemPrompt}
      </output>
      <output aria-label="Settings draft dirty">
        {String(form.formState.isDirty)}
      </output>
      <output aria-label="Saved connection count">{connections?.length}</output>
      <RippleButton onClick={failProviderDiscovery}>
        Simulate discovery failure
      </RippleButton>
      <ModelPicker
        aria-label="Composer model"
        value={model}
        onValueChange={setModel}
      />
      <output aria-label="Selected reference">{model}</output>
    </main>
  )
}
