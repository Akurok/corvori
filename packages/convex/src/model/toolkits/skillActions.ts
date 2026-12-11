'use node'

import { stableStringify } from '@cv/core/stable-json'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { ToolkitSkillReadArgs } from '../../validators/skills'
import { toolkitRequest } from './transport'

export async function readSkill(ctx: ActionCtx, args: ToolkitSkillReadArgs) {
  const { toolkitId, ...access } = await ctx.runQuery(
    internal.toolkits._skillAccess,
    args,
  )
  const result = await toolkitRequest('read', access)
  // Revocation while reading cannot publish newly inaccessible instructions
  const current = await ctx.runQuery(internal.toolkits._skillAccess, args)
  if (stableStringify({ toolkitId, ...access }) !== stableStringify(current)) {
    error('Toolkit skill access changed while reading', 409)
  }
  return result
}
