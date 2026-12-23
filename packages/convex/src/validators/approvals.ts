import { type Infer, v } from 'convex/values'

export const approvalModeValidator = v.union(
  v.literal('ask'),
  v.literal('unrestricted'),
)

export type ApprovalMode = Infer<typeof approvalModeValidator>

export const exactShellDetailsValidator = v.object({
  command: v.string(),
  shell: v.string(),
})

export type ExactShellDetails = Infer<typeof exactShellDetailsValidator>

export const revokeSessionApprovalValidator = v.object({
  sessionId: v.id('sessions'),
  list: v.union(v.literal('shell'), v.literal('shellExact'), v.literal('paths'),
    v.literal('sites')),
  value: v.string(),
})

export type RevokeSessionApprovalArgs = Infer<typeof revokeSessionApprovalValidator>

export const toolApprovalsValidator = v.object({
  /** Whether unsafe tools will require user approval. */
  mode: v.optional(approvalModeValidator),
  /** Tool names auto-approved for the whole session. */
  tools: v.optional(v.array(v.string())),
  /** Allow-listed shell command patterns. */
  shell: v.optional(v.array(v.string())),
  /** Digests of exact commands and shells approved for host execution. */
  shellExact: v.optional(v.array(v.string())),
  sites: v.optional(v.array(v.string())),
  /** Allow-listed sensitive paths. */
  paths: v.optional(v.array(v.string())),
})

export const rememberScopeValidator = v.union(
  v.literal('patterns'),
  v.literal('paths'),
)

export const pathRecheckValidator = v.object({
  streamId: v.id('streams'),
  generation: v.number(),
  messageId: v.id('messages'),
  contentId: v.id('messageContents'),
  token: v.string(),
})
export type PathRecheck = Infer<typeof pathRecheckValidator>

export const pathDecisionValidator = v.object({
  id: v.string(),
  approvalId: v.string(),
  inputKey: v.string(),
  approved: v.boolean(),
  status: v.union(v.null(), v.literal('analysis'), v.literal('paths'),
    v.literal('forbidden')),
  paths: v.array(v.string()),
  agentPaths: v.optional(v.array(v.string())),
  hold: v.optional(v.literal('plan')),
})
export type PathDecision = Infer<typeof pathDecisionValidator>

export const finishPathRecheckValidator = v.object({
  ...pathRecheckValidator.fields,
  policyKey: v.optional(v.string()),
  decisions: v.optional(v.array(pathDecisionValidator)),
})
export type FinishPathRecheck = Infer<typeof finishPathRecheckValidator>
