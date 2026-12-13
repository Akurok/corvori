import { sha256 } from '@cv/core/sha256'
import { stableStringify } from '@cv/core/stable-json'
import { ASK_TOOL_NAME, EDIT_PLAN_TOOL_NAME, isPlanDraftTool, WRITE_PLAN_TOOL_NAME } from '@cv/core/tool-names'

import type { MutationCtx } from '../../_generated/server'
import type { PrepareCapabilitiesArgs } from '../../validators/streams'
import { buildModeNoteContent } from '../chat/notes'
import { capabilitySource } from '../tool/capabilitySource'
import type { ToolDefinition, ToolkitContext, ToolManifest } from '../tool/manifest'
import { providerToolName, sameDefinition } from '../tool/manifest'
import { insertAnchoredNote, latestModeContext, prepareContextNote } from './contextNotes'
import { _getContext } from './reads'
import type { StreamContext } from './types'

/** Accepts the state and its announcement together, fencing stale preparations. */
export async function prepareCapabilities(
  ctx: MutationCtx,
  args: PrepareCapabilitiesArgs,
) {
  const current = await _getContext(ctx, args)
  if (!current || (await capabilitySource(current)) !== args.source) {
    return false
  }

  const cache = current.sessionCache
  if (cache?.tools?.contextId !== args.contextId) return false

  const planChange = await prepareModeContext(ctx, current, args)
  const content = capabilityNote(cache.effectiveTools, args.manifest, planChange)
  if (content) {
    const guidance = execGuidance(cache.tools, args.manifest)
    const prepared = await prepareContextNote(
      ctx,
      {
        ...args,
        fingerprint: await sha256(stableStringify(args.manifest)),
        content: guidance ? `${content}\n\n${guidance}` : content,
      },
      'capabilities',
      !!planChange,
    )
    if (!prepared) return false
  }
  await ctx.db.patch(cache._id, {
    effectiveTools: args.manifest,
    capabilitySource: args.source,
  })
  await ctx.db.patch(args.streamId, {
    skillCatalogSource: args.skillCatalogSource,
    skillAvailability: args.skillAvailability,
  })

  return true
}

/** Compares the issued contract with the mode instructions in this turn's history. */
async function prepareModeContext(
  ctx: MutationCtx,
  { session, stream, sessionCache }: StreamContext,
  { manifest, contextId }: PrepareCapabilitiesArgs,
) {
  const command = stream.command
  if (command.kind !== 'invoke' && command.kind !== 'retry') return undefined

  const mode = session.mode === 'plan' ? 'plan' : undefined
  if (command.mode !== mode) {
    await ctx.db.patch(stream._id, { command: { ...command, mode } })
  }

  const previous = await latestModeContext(ctx, stream)
  const from = previous?.to ?? 'normal'
  const to = mode ?? 'normal'
  const canAsk = manifest.names.includes(ASK_TOOL_NAME)
  const planTools = manifest.names.includes(WRITE_PLAN_TOOL_NAME)
  const knewPlanTools = previous?.planTools === true
    && previous.contextId === contextId
  const toolsChanged = previous?.planTools !== planTools
    || (planTools && !knewPlanTools)
    || (previous?.canAsk ?? false) !== canAsk
  if (from !== to || (mode && toolsChanged)) {
    const content = buildModeNoteContent(to, {
      canAsk,
      planTools,
      subagent: !!session.parent,
    })
    await insertAnchoredNote(ctx, stream, 'mode', content, {
      from,
      to,
      contextId,
      planTools,
      canAsk,
    })
  }
  if (planTools && !knewPlanTools) return 'Enabled'
  const previouslyEnabled = previous?.planTools
    ?? sessionCache?.effectiveTools?.names.includes(WRITE_PLAN_TOOL_NAME)
  if (!planTools && previouslyEnabled) return 'Disabled'
}

/** Describes changes to callable contracts and active toolkits. */
function capabilityNote(
  previous: ToolManifest | undefined,
  next: ToolManifest,
  planChange: 'Enabled' | 'Disabled' | undefined,
) {
  const changes = [
    ...(planChange
      ? [`${planChange} tools: ${WRITE_PLAN_TOOL_NAME}, ${EDIT_PLAN_TOOL_NAME}.`]
      : []),
    ...(previous
      ? [
        ...toolkitChanges(previous.toolkits ?? [], next.toolkits ?? []),
        ...toolChanges(nonPlanningDefinitions(previous), nonPlanningDefinitions(next)),
      ]
      : []),
  ]
  if (!changes.length) return undefined

  const definitions = next.definitions ?? []

  return [
    'Your capabilities have changed; this note supersedes earlier capability notes.',
    ...changes,
    `Available: ${
      definitions.map((entry) => providerToolName(entry.name)).join(', ')
      || 'none'
    }.`,
  ].join('\n')
}

function nonPlanningDefinitions(manifest: ToolManifest) {
  return manifest.definitions?.filter(({ name }) => !isPlanDraftTool(name)) ?? []
}

function execGuidance(frozen: ToolManifest, current: ToolManifest) {
  const native = new Map(
    frozen.definitions?.map((entry) => [providerToolName(entry.name), entry]),
  )
  const changed = current.definitions?.filter(entry =>
    isPlanDraftTool(entry.name)
    || !sameDefinition(native.get(providerToolName(entry.name)), entry)
  ) ?? []
  if (!changed.length) return undefined
  return [
    'New and updated tools can only be called via `exec`; you cannot call them directly.',
    'To understand how to use a new/updated tool, call `tools.info(<tool_name>)` inside `exec`.',
  ].join('\n')
}

function toolChanges(previous: ToolDefinition[], next: ToolDefinition[]) {
  const before = new Map(
    previous.map((entry) => [providerToolName(entry.name), entry]),
  )
  const after = new Set(next.map((entry) => providerToolName(entry.name)))

  const added = next
    .filter((entry) => !before.has(providerToolName(entry.name)))
    .map((entry) => providerToolName(entry.name))

  const removed = previous
    .filter((entry) => !after.has(providerToolName(entry.name)))
    .map((entry) => providerToolName(entry.name))

  const changed = next
    .filter((entry) => {
      const old = before.get(providerToolName(entry.name))
      return old && !sameDefinition(old, entry)
    })
    .map((entry) => providerToolName(entry.name))

  return [
    ...(added.length ? [`Enabled tools: ${added.join(', ')}.`] : []),
    ...(changed.length ? [`Updated tools: ${changed.join(', ')}.`] : []),
    ...(removed.length ? [`Disabled tools: ${removed.join(', ')}.`] : []),
  ]
}

function toolkitChanges(previous: ToolkitContext[], next: ToolkitContext[]) {
  const before = new Map(previous.map((entry) => [entry.id, entry]))
  const after = new Set(next.map((entry) => entry.id))

  const added = next
    .filter((entry) => !before.has(entry.id))
    .map((entry) => entry.name)

  const updated = next
    .filter(
      (entry) =>
        before.has(entry.id)
        && stableStringify(before.get(entry.id)) !== stableStringify(entry),
    )
    .map((entry) => entry.name)

  const removed = previous
    .filter((entry) => !after.has(entry.id))
    .map((entry) => entry.name)

  return [
    ...(added.length ? [`Toolkits enabled: ${added.join(', ')}.`] : []),
    ...(updated.length ? [`Toolkits updated: ${updated.join(', ')}.`] : []),
    ...(removed.length
      ? [`Toolkits disabled or unavailable: ${removed.join(', ')}.`]
      : []),
  ]
}
