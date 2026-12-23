import {
  type useMcpServers,
  type useModelProviders,
  type usePromptItems,
  type useReminderItems,
  type useSettings,
} from '@/hooks/chat'
import { FONT_OVERRIDE_KEYS } from '@/hooks/font'
import { providerForm } from '@/lib/provider-settings'
import { type SettingsOverride } from '@/lib/settings-override'
import { generateId } from '@/lib/utils'
import {
  DEFAULT_SETTINGS,
  SOURCE_COLOR,
  createDefaultCompactionPrompts,
  createDefaultImpersonationPrompts,
} from '@cv/convex/model/defaults'
import { type WebSearchInstance, isSearchEngineId } from '@cv/core/types'

import type {
  SettingsFormValues,
  WebSearchInstanceFormValues,
} from './settings-schema'

export function defaultSettingsValues() {
  return {
    displayName: '',
    scrollMode: DEFAULT_SETTINGS.scrollMode,
    mathMode: DEFAULT_SETTINGS.mathMode,
    invertSend: DEFAULT_SETTINGS.invertSend,
    groupBySender: DEFAULT_SETTINGS.groupBySender,
    messageBackgrounds: DEFAULT_SETTINGS.messageBackgrounds,
    followAgentThemeColor: DEFAULT_SETTINGS.followAgentThemeColor,
    avatarSize: DEFAULT_SETTINGS.avatarSize,
    titleModel: null,
    titleSystemPrompt: DEFAULT_SETTINGS.titleSystemPrompt,
    webSearchInstances: DEFAULT_SETTINGS.webSearchInstances,
    mcpServers: [],
    uiFont: DEFAULT_SETTINGS.uiFont,
    chatFont: DEFAULT_SETTINGS.chatFont,
    monoFont: DEFAULT_SETTINGS.monoFont,
    chatFontSize: DEFAULT_SETTINGS.chatFontSize,
    override: {
      fonts: {
        enabled: false,
        uiFont: DEFAULT_SETTINGS.uiFont,
        chatFont: DEFAULT_SETTINGS.chatFont,
        monoFont: DEFAULT_SETTINGS.monoFont,
        chatFontSize: DEFAULT_SETTINGS.chatFontSize,
      },
    },
    chatWidth: DEFAULT_SETTINGS.chatWidth,
    customCss: DEFAULT_SETTINGS.customCss,
    codeBlockHighlighting: DEFAULT_SETTINGS.codeBlockHighlighting,
    codeBlockLineNumbers: DEFAULT_SETTINGS.codeBlockLineNumbers,
    shell: DEFAULT_SETTINGS.shell,
    allowInteractiveShells: DEFAULT_SETTINGS.allowInteractiveShells,
    allowSandboxNetworkAccess: DEFAULT_SETTINGS.allowSandboxNetworkAccess,
    themeColor: SOURCE_COLOR,
    themeMode: DEFAULT_SETTINGS.themeMode,
    libraryPrompts: [],
    libraryReminders: [],
    compactionPrompts: createDefaultCompactionPrompts(),
    impersonationPrompts: createDefaultImpersonationPrompts(),
    providers: [],
  }
}

type LoadedSettingsInput = {
  settings: NonNullable<ReturnType<typeof useSettings>>
  providers: NonNullable<ReturnType<typeof useModelProviders>>
  mcpServers: NonNullable<ReturnType<typeof useMcpServers>>
  libraryPrompts: ReturnType<typeof usePromptItems>
  libraryReminders: ReturnType<typeof useReminderItems>
  compactionPrompts: ReturnType<typeof usePromptItems>
  impersonationPrompts: ReturnType<typeof usePromptItems>
  override: SettingsOverride
}

export function loadedSettingsValues({
  settings,
  providers,
  mcpServers,
  libraryPrompts,
  libraryReminders,
  compactionPrompts,
  impersonationPrompts,
  override,
}: LoadedSettingsInput) {
  const fontsEnabled = FONT_OVERRIDE_KEYS.some(
    (key) => override[key] !== undefined,
  )
  return {
    displayName: settings.displayName ?? '',
    scrollMode: settings.scrollMode,
    mathMode: settings.mathMode,
    invertSend: settings.invertSend,
    groupBySender: settings.groupBySender,
    messageBackgrounds: settings.messageBackgrounds,
    followAgentThemeColor: settings.followAgentThemeColor,
    avatarSize: settings.avatarSize,
    titleModel: settings.titleModel ?? null,
    titleSystemPrompt: settings.titleSystemPrompt,
    webSearchInstances: settings.webSearchInstances.map((i) => ({
      ...i,
      _clientId: generateId(),
    })),
    mcpServers: (mcpServers ?? []).map((server) => ({
      id: server.id,
      serverId: server._id,
      catalogId: server.catalogId,
      label: server.label,
      url: server.url,
      command: server.command,
      argsJson: JSON.stringify(server.args ?? []),
      cwd: server.cwd,
      envJson: JSON.stringify(server.env ?? {}),
      secretEnvNames: server.secretEnvNames,
      startupTimeoutMs: server.startupTimeoutMs,
      requestTimeoutMs: server.requestTimeoutMs,
      maxTotalTimeoutMs: server.maxTotalTimeoutMs,
      transport: server.transport,
      enabled: server.enabled,
      brokerEnabled: server.brokerEnabled,
      hasKey: server.hasKey,
      tools: server.tools,
      _clientId: generateId(),
    })),
    uiFont: settings.uiFont,
    chatFont: settings.chatFont,
    monoFont: settings.monoFont,
    chatFontSize: settings.chatFontSize,
    override: {
      fonts: {
        enabled: fontsEnabled,
        uiFont: override.uiFont ?? settings.uiFont,
        chatFont: override.chatFont ?? settings.chatFont,
        monoFont: override.monoFont ?? settings.monoFont,
        chatFontSize: override.chatFontSize ?? settings.chatFontSize,
      },
    },
    chatWidth: settings.chatWidth,
    customCss: settings.customCss,
    codeBlockHighlighting: settings.codeBlockHighlighting,
    codeBlockLineNumbers: settings.codeBlockLineNumbers,
    shell: settings.shell,
    allowInteractiveShells: settings.allowInteractiveShells,
    allowSandboxNetworkAccess: settings.allowSandboxNetworkAccess
      ?? DEFAULT_SETTINGS.allowSandboxNetworkAccess,
    themeColor: settings.theme?.source ?? SOURCE_COLOR,
    themeMode: settings.themeMode,
    libraryPrompts: libraryPrompts as SettingsFormValues['libraryPrompts'],
    libraryReminders: libraryReminders,
    compactionPrompts: compactionPrompts.length
      ? compactionPrompts
      : createDefaultCompactionPrompts(),
    impersonationPrompts: impersonationPrompts.length
      ? impersonationPrompts
      : createDefaultImpersonationPrompts(),
    providers: providers.map(providerForm),
  }
}

export function withoutSecrets(values: SettingsFormValues): SettingsFormValues {
  return {
    ...values,
    providers: values.providers.map(({ apiKey: _, ...p }) => p),
    mcpServers: values.mcpServers.map(
      ({ apiKey: _, secretEnvJson: __, ...server }) => server,
    ),
  }
}

export function normalizeWebSearchInstances(
  instances: WebSearchInstanceFormValues[],
): WebSearchInstance[] {
  const seen = new Set<string>()
  const normalized: WebSearchInstance[] = []

  for (const instance of instances) {
    const url = instance.url.trim()
    if (!url || !isSearchEngineId(instance.engine)) continue

    const key = `${instance.engine}:${url}`
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push({ engine: instance.engine, url })
  }

  return normalized
}
