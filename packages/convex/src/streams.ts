import { v } from 'convex/values'
import { finishPathRecheck, pathRecheckSnapshot } from './model/chat/pathRecheck'
import { finishPathRecheckValidator, pathRecheckValidator } from './validators/approvals'

import { internalMutation, internalQuery } from './_generated/server'
import { authQuery } from './functions'
import { prepareSkillContext } from './model/skills/context'
import { prepareCapabilities } from './model/stream/capabilities'
import { prepareMcpContext, prepareSandboxContext, prepareWorkspaceContext } from './model/stream/contextNotes'
import * as StreamLifecycle from './model/stream/lifecycle'
import * as StreamMeta from './model/stream/lifecycleMeta'
import { _startManualCompaction as startManualCompaction } from './model/stream/manualCompaction'
import { _getStepModel as getStepModel } from './model/stream/modelSettings'
import * as ProviderHistory from './model/stream/providerHistory'
import * as ProviderRequests from './model/stream/providerRequests'
import * as StreamReads from './model/stream/reads'
import { wakeSleep } from './model/stream/sleep'
import * as StreamSubagents from './model/stream/subagents'
import { startScriptTask } from './model/stream/subagentTasks'
import { _compactAtThreshold as compactAtThreshold } from './model/stream/thresholdCompaction'
import { claimHostShell, executionApprovals } from './model/tool/executionApprovals'
import { attachmentFilesystemContext, filesystemToolContext } from './model/tool/filesystemContext'
import { assertToolAccess } from './model/tool/liveAccess'
import { readDecisions } from './model/workspaceExec/approval'
import { checkAgain, parkedCells } from './model/workspaceExec/lifecycle'
import { commitExecResult, reserveExecResults } from './model/workspaceExec/resultCommit'
import { savedExecResult } from './model/workspaceExec/resultRecords'
import { commitExecResultValidator, loadExecResultValidator, reserveExecResultsValidator } from './validators/execResults'
import * as V from './validators/streams'
import { saveStreamMetaArgsValidator, scheduleStreamRetryArgsValidator } from './validators/streams'

export const _execScriptDecisions = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: readDecisions,
})

export const _reserveExecResults = internalMutation({
  args: reserveExecResultsValidator.fields,
  handler: reserveExecResults,
})

export const _commitExecResult = internalMutation({
  args: commitExecResultValidator.fields,
  handler: commitExecResult,
})

export const _savedExecResult = internalQuery({
  args: loadExecResultValidator.fields,
  handler: savedExecResult,
})

export const _startScriptTask = internalMutation({
  args: { ...V.streamExecutionArgsValidator.fields, toolCallId: v.string() },
  handler: startScriptTask,
})

export const _parkedExecScripts = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: parkedCells,
})

export const _checkedExecScripts = internalMutation({
  args: V.execScriptProbeValidator.fields,
  handler: (ctx, { lost, ...args }) => checkAgain(ctx, args, lost),
})

export const activeSessionIdsForSessions = authQuery({
  args: { sessionIds: v.array(v.id('sessions')) },
  handler: StreamReads.activeSessionIdsForSessions,
})

export const _getContext = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamReads._getContext,
})

export const _getStepPreflight = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamReads._getStepPreflight,
})

export const _getStepModel = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: getStepModel,
})

export const _getProviderHistory = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: ProviderHistory._getProviderHistory,
})

export const _getProviderHistorySnapshot = internalQuery({
  args: V.providerHistorySnapshotArgsValidator.fields,
  handler: ProviderHistory._getProviderHistorySnapshot,
})

export const _hasActiveMedia = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamReads._hasActiveMedia,
})

export const _isActive = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamReads._isActive,
})

export const _claim = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamLifecycle._claim,
})

export const _patchMessage = internalMutation({
  args: V.patchStreamMessageArgsValidator.fields,
  handler: StreamLifecycle._patchMessage,
})

export const _appendDelta = internalMutation({
  args: V.appendStreamDeltaArgsValidator.fields,
  handler: StreamLifecycle._appendDelta,
})

export const _continue = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamLifecycle._continue,
})

export const _compactAtThreshold = internalMutation({
  args: V.compactAtThresholdArgsValidator.fields,
  handler: compactAtThreshold,
})

export const _startManualCompaction = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: startManualCompaction,
})

export const _recordStep = internalMutation({
  args: V.recordStreamStepArgsValidator.fields,
  handler: StreamLifecycle._recordStep,
})

export const _saveMeta = internalMutation({
  args: saveStreamMetaArgsValidator.fields,
  handler: StreamLifecycle._saveMeta,
})

export const _finishStep = internalMutation({
  args: V.finishStreamStepArgsValidator.fields,
  handler: StreamLifecycle._finishStep,
})

export const _saveSessionCache = internalMutation({
  args: V.saveStreamCacheArgsValidator.fields,
  handler: StreamMeta.saveCache,
})

export const _complete = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamLifecycle._complete,
})

export const _getStopState = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamReads._getStopState,
})

export const _honorSoftStop = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamLifecycle._honorSoftStop,
})

export const _suspendStep = internalMutation({
  args: V.suspendStreamStepArgsValidator.fields,
  handler: StreamSubagents._suspendStep,
})

export const _wakeSleep = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: wakeSleep,
})

export const _fail = internalMutation({
  args: V.failStreamArgsValidator.fields,
  handler: StreamLifecycle._fail,
})

export const _scheduleRetry = internalMutation({
  args: scheduleStreamRetryArgsValidator.fields,
  handler: StreamLifecycle._scheduleRetry,
})

export const _omitActiveMedia = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamLifecycle._omitActiveMedia,
})

export const _handoff = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamLifecycle._handoff,
})

export const _heartbeat = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: StreamLifecycle._heartbeat,
})

export const _finalizeStopped = internalMutation({
  args: { streamId: v.id('streams') },
  handler: StreamLifecycle._finalizeStopped,
})

export const prune = internalMutation({
  args: {},
  handler: StreamLifecycle._prune,
})

export const _trackOffloadedOutput = internalMutation({
  args: V.trackStreamOutputArgsValidator.fields,
  handler: StreamLifecycle._trackOffloadedOutput,
})

export const pruneOrphanedOutputs = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    cutoff: v.optional(v.number()),
  },
  handler: StreamLifecycle.pruneOrphanedOutputs,
})

export const _saveLog = internalMutation({
  args: V.saveStreamLogArgsValidator.fields,
  handler: StreamMeta.saveLog,
})

export const _assertToolAccess = internalQuery({
  args: V.assertToolAccessArgsValidator.fields,
  handler: assertToolAccess,
})

export const _prepareCapabilities = internalMutation({
  args: V.prepareCapabilitiesArgsValidator.fields,
  handler: prepareCapabilities,
})

export const _prepareSkillContext = internalMutation({
  args: V.prepareContextNoteArgsValidator.fields,
  handler: prepareSkillContext,
})

export const _prepareWorkspaceContext = internalMutation({
  args: V.prepareContextNoteArgsValidator.fields,
  handler: prepareWorkspaceContext,
})

export const _prepareSandboxContext = internalMutation({
  args: V.prepareContextNoteArgsValidator.fields,
  handler: prepareSandboxContext,
})

export const _prepareMcpContext = internalMutation({
  args: V.prepareContextNoteArgsValidator.fields,
  handler: prepareMcpContext,
})

export const _getFilesystemContext = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: filesystemToolContext,
})

export const _getAttachmentFilesystemContext = internalQuery({
  args: V.streamExecutionArgsValidator.fields,
  handler: attachmentFilesystemContext,
})

export const _claimHostShell = internalMutation({
  args: V.claimHostShellArgsValidator.fields,
  handler: claimHostShell,
})

export const _getExecutionApprovals = internalQuery({
  args: {
    ...V.streamExecutionArgsValidator.fields,
    call: v.optional(
      v.object({ id: v.string(), name: v.string(), input: v.any() }),
    ),
  },
  handler: executionApprovals,
})

export const _resolveProviderCacheId = internalMutation({
  args: V.resolveProviderCacheIdArgsValidator.fields,
  handler: ProviderRequests.resolveProviderCacheId,
})

export const _prepareProviderRequest = internalMutation({
  args: V.prepareProviderRequestArgsValidator.fields,
  handler: ProviderRequests.prepareProviderRequest,
})

export const _saveProviderContinuity = internalMutation({
  args: V.saveProviderContinuityArgsValidator.fields,
  handler: ProviderRequests.saveProviderContinuity,
})

export const _clearProviderContinuity = internalMutation({
  args: V.streamExecutionArgsValidator.fields,
  handler: ProviderRequests.clearProviderContinuity,
})

export const _getPathRecheck = internalQuery({
  args: pathRecheckValidator.fields,
  handler: pathRecheckSnapshot,
})

export const _finishPathRecheck = internalMutation({
  args: finishPathRecheckValidator.fields,
  handler: finishPathRecheck,
})
