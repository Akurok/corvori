import { DEFAULT_SETTINGS } from '@cv/convex/model/defaults'
import { PROMPT_MARKERS } from '@cv/convex/model/prompt/markers'
import { isProviderKey, providerRequiresBaseURL } from '@cv/convex/model/provider/known'
import { compatibleModelsURL } from '@cv/core/compatible-endpoint'
import { parseModelExtraParameters } from '@cv/core/model-parameters'
import { parseProviderExtraHeaders } from '@cv/core/provider-headers'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import type { ModelReasoning } from '@cv/core/types'
import { REASONING_TIERS } from '@cv/core/types'
import { MCP_TRANSPORTS, SEARCH_ENGINE_IDS } from '@cv/core/types'
import { isMcpUrl } from '@cv/core/types'
import { z } from 'zod/v4'

import { parseMcpLaunch } from './mcp-launch'

const searchEngineSchema = z.enum(SEARCH_ENGINE_IDS)

export const webSearchInstanceSchema = z.object({
  engine: searchEngineSchema,
  url: z.url(),
  _clientId: z.string().optional(),
})

const mcpTransportSchema = z.enum(MCP_TRANSPORTS)

export const mcpToolMetaSchema = z.object({
  name: z.string(),
  allowInReadOnly: z.boolean().optional(),
  nameOverride: z.string().optional(),
  description: z.string().optional(),
  descriptionOverride: z.string().optional(),
  inputSchema: z.string().optional(),
  enabled: z.boolean().optional(),
  diagnostic: z.string().optional(),
})

export const mcpServerSchema = z
  .object({
    id: z.string(),
    /** Set once the server exists in the database. */
    serverId: z.string().optional(),
    catalogId: z.string().optional(),
    label: z.string(),
    url: z.string(),
    command: z.string().optional(),
    argsJson: z.string().optional(),
    cwd: z.string().optional(),
    envJson: z.string().optional(),
    secretEnvJson: z.string().optional(),
    secretEnvNames: z.array(z.string()).optional(),
    startupTimeoutMs: z.number().int().min(100).max(300000).optional(),
    requestTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
    maxTotalTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
    transport: mcpTransportSchema,
    apiKey: z.string().optional(),
    /** Whether a key is already set in the database. */
    hasKey: z.boolean().default(false),
    enabled: z.boolean(),
    brokerEnabled: z.boolean().optional(),
    tools: z.array(mcpToolMetaSchema).optional(),
    _clientId: z.string().optional(),
  })
  .superRefine((server, ctx) => {
    if (server.transport === 'stdio') {
      if (!server.command?.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['command'],
          message: 'A local command is required',
        })
      }
      try {
        parseMcpLaunch(server)
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          path: ['argsJson'],
          message: error instanceof Error
            ? error.message
            : 'Invalid launch configuration',
        })
      }
    } else if (!isMcpUrl(server.url, server.transport)) {
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'URL scheme does not match transport',
      })
    }
  })

export const modelEntrySchema = z
  .object({
    id: z.string(),
    _clientId: z.string().optional(),
    _savedId: z.string().optional(),
    categoryEdit: z.discriminatedUnion('action', [
      z.object({ action: z.literal('assign'), categoryId: z.string().nullable() }),
      z.object({ action: z.literal('createCategory'), name: z.string() }),
    ]).nullish(),
    label: z.string().optional(),
    contextWindow: z
      .number()
      .nonnegative('Enter a non-negative number.')
      .optional(),
    outputTokens: z.number().int().positive().optional(),
    trimContext: z.boolean().optional(),
    reasoning: z
      .discriminatedUnion('type', [
        z.object({
          type: z.literal('effort'),
          efforts: z.array(z.enum(REASONING_TIERS)),
        }),
        z.object({
          type: z.literal('binary'),
          parameter: z.string().min(1, 'Parameter name is required'),
        }),
        z.object({ type: z.literal('none') }),
      ])
      .optional(),
    discovered: z
      .object({
        label: z.string().optional(),
        contextWindow: z.number().optional(),
        reasoning: z.custom<ModelReasoning>().optional(),
      })
      .optional(),
    source: z.enum(['manual', 'discovered']).optional(),
    available: z.boolean().optional(),
    inference: z
      .object({
        temperature: z.number().optional(),
        topP: z.number().optional(),
        frequencyPenalty: z.number().optional(),
        presencePenalty: z.number().optional(),
        repeatPenalty: z.number().optional(),
      })
      .optional(),
    extraParameters: z.string().optional(),
  })
  .superRefine((model, ctx) => {
    if (model.trimContext && !model.contextWindow) {
      ctx.addIssue({
        code: 'custom',
        path: ['contextWindow'],
        message: 'Set a positive context window to enable trimming',
      })
    }
    try {
      parseModelExtraParameters(model.extraParameters)
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['extraParameters'],
        message: error instanceof Error ? error.message : 'Invalid JSON',
      })
    }
  })

export const providerSchema = z
  .object({
    id: z.string(),
    connectionId: z.string().optional(),
    configRevision: z.number().optional(),
    previewId: z.string().optional(),
    name: z.string().optional(),
    auth: z.enum(['apiKey', 'chatgpt']).optional(),
    apiKey: z.string().optional(),
    hasKey: z.boolean().default(false),
    baseURL: z.string().optional(),
    modelDiscoveryURL: z.string().trim().optional(),
    extraHeaders: z.string().optional(),
    enabled: z.boolean(),
    models: z.array(modelEntrySchema),
    _clientId: z.string().optional(),
  })
  .superRefine((provider, ctx) => {
    if (!isProviderKey(provider.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: provider.id.trim()
          ? 'Unsupported provider type'
          : 'Provider is required',
      })
    } else if (
      providerRequiresBaseURL(provider.id)
      && !provider.baseURL?.trim()
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseURL'],
        message: 'Base URL is required for this provider',
      })
    }

    const hasDiscoveryOverride = provider.id === OPENAI_COMPATIBLE_PROVIDER_KEY
      && !!provider.modelDiscoveryURL
    if (hasDiscoveryOverride) {
      try {
        compatibleModelsURL(provider)
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          path: ['modelDiscoveryURL'],
          message: error instanceof Error ? error.message : 'Invalid discovery URL',
        })
      }
    }

    try {
      parseProviderExtraHeaders(provider.extraHeaders)
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['extraHeaders'],
        message: error instanceof Error ? error.message : 'Invalid JSON',
      })
    }
  })

export const promptSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
  enabled: z.boolean(),
  visible: z.boolean(),
  starter: z.boolean().default(false),
})

export const promptMarkerSchema = z.object({
  type: z.enum(PROMPT_MARKERS),
})

export const promptItemSchema = z.union([promptSchema, promptMarkerSchema])

export const reminderPromptSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
  enabled: z.boolean(),
  interval: z.number().int().min(1),
  eager: z.boolean().optional(),
})

export const overrideSchema = z.object({
  fonts: z.object({
    enabled: z.boolean(),
    uiFont: z.string(),
    chatFont: z.string(),
    monoFont: z.string(),
    chatFontSize: z.number(),
  }),
})

export const settingsFormSchema = z.object({
  displayName: z.string(),
  scrollMode: z.enum(['follow', 'into-view']),
  mathMode: z.enum(['off', 'single', 'double']),
  invertSend: z.boolean(),
  groupBySender: z.boolean(),
  messageBackgrounds: z.boolean(),
  followAgentThemeColor: z.boolean(),
  avatarSize: z.number(),
  titleModel: z.string().nullable(),
  titleSystemPrompt: z.string(),
  webSearchInstances: z.array(webSearchInstanceSchema),
  mcpServers: z.array(mcpServerSchema),
  uiFont: z.string(),
  chatFont: z.string(),
  monoFont: z.string(),
  chatFontSize: z.number(),
  override: overrideSchema,
  chatWidth: z.number(),
  customCss: z.string(),
  codeBlockHighlighting: z.boolean(),
  codeBlockLineNumbers: z.boolean(),
  shell: z.string(),
  allowInteractiveShells: z.boolean().default(false), // dprint-ignore
  allowSandboxNetworkAccess: z.boolean().default(DEFAULT_SETTINGS.allowSandboxNetworkAccess),
  themeColor: z.string(),
  themeMode: z.enum(['system', 'light', 'dark']),
  libraryPrompts: z.array(promptSchema),
  libraryReminders: z.array(reminderPromptSchema),
  compactionPrompts: z.array(promptSchema),
  impersonationPrompts: z.array(promptSchema),
  providers: z.array(providerSchema),
  removedProviders: z
    .array(z.object({ providerId: z.string(), configRevision: z.number() }))
    .optional(),
})

export type SettingsFormValues = z.infer<typeof settingsFormSchema>
export type ProviderFormValues = z.infer<typeof providerSchema>
export type ModelEntryFormValues = z.infer<typeof modelEntrySchema>
export type LibraryPrompt = z.infer<typeof promptSchema>
export type WebSearchInstanceFormValues = z.infer<typeof webSearchInstanceSchema>
export type McpServerFormValues = z.infer<typeof mcpServerSchema>
export type McpToolMetaFormValues = z.infer<typeof mcpToolMetaSchema>
