'use node'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { PathDecision, PathRecheck } from '../../validators/approvals'
import { sidecarDefaultShell } from '../sidecar'
import { resolvePersonalWorkspace } from '../skills/runtime'
import { rememberedPathDecision, unverifiable } from '../tool/rememberedPathPolicy'
import { filesystemWorkspace } from '../tool/sessionFilesystem'

export async function recheckPaths(
  ctx: ActionCtx,
  args: PathRecheck,
): Promise<void> {
  let policyKey: string | undefined
  let decisions: PathDecision[] | undefined
  try {
    const snapshot = await ctx.runQuery(internal.streams._getPathRecheck, args)
    if (!snapshot) return
    policyKey = snapshot.policyKey
    const { scope } = snapshot
    const project = await resolvePersonalWorkspace(scope.agent,
      scope.session.workspace)
    const workspace = filesystemWorkspace({
      ...scope.session,
      workspace: project,
    })
    const context = {
      sessionId: scope.root,
      ownerId: scope.session._id,
      workspace,
      workspaceId: workspace.workspaceId,
      allowInteractiveShells: scope.allowInteractiveShells,
      shell: scope.shell
        || (snapshot.calls.some((call) => call.name === 'shell')
          ? await sidecarDefaultShell()
          : undefined),
      approvals: async () => scope.policy.approvals,
      isPlanMode: async () => scope.plan,
    }
    decisions = await Promise.all(snapshot.calls.map(async (call) => {
      const result = scope.names.includes(call.name)
        ? await rememberedPathDecision(context, call, scope.policy.sessionPaths)
          .catch(() => unverifiable)
        : unverifiable
      return {
        id: call.id,
        approvalId: call.approvalId,
        inputKey: call.inputKey,
        ...result,
      }
    }))
  } finally {
    await ctx.runMutation(internal.streams._finishPathRecheck, {
      ...args,
      policyKey,
      decisions,
    })
  }
}
