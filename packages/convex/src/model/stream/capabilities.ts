import { sha256 } from '@cv/core/sha256'
import { stableStringify } from '@cv/core/stable-json'

import type { MutationCtx } from '../../_generated/server'
import type { PrepareCapabilitiesArgs } from '../../validators/streams'
import { capabilitySource } from '../tool/capabilitySource'
import type { ToolDefinition, ToolkitContext, ToolManifest } from '../tool/manifest'
import { providerToolName, sameDefinition } from '../tool/manifest'
import { prepareContextNote } from './contextNotes'
import { _getContext } from './reads'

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

  const previous = cache.effectiveTools
  const content = previous && capabilityNote(previous, args.manifest)
  if (content) {
    const prepared = await prepareContextNote(
      ctx,
      {
        ...args,
        fingerprint: await sha256(stableStringify(args.manifest)),
        content,
      },
      'capabilities',
      execGuidance(cache.tools, args.manifest),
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

/** Describes changes to callable contracts and active toolkits. */
function capabilityNote(previous: ToolManifest, next: ToolManifest) {
  const definitions = next.definitions ?? []
  const changes = [
    ...toolkitChanges(previous.toolkits ?? [], next.toolkits ?? []),
    ...toolChanges(previous.definitions ?? [], definitions),
  ]
  if (!changes.length) return undefined

  return [
    'Your capabilities have changed; this note supersedes earlier capability notes.',
    ...changes,
  ].join('\n')
}

function execGuidance(frozen: ToolManifest, current: ToolManifest) {
  const native = new Map(
    frozen.definitions?.map((entry) => [providerToolName(entry.name), entry]),
  )
  const changed =
    current.definitions?.filter(entry =>
      !sameDefinition(native.get(providerToolName(entry.name)), entry)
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
