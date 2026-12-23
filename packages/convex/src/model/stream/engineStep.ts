'use node'

import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { truncateTitleExcerpt } from '@cv/core/title-generation'
import { hasPendingQuestions } from '@cv/core/utils/ask'
import { hasPendingYield } from '@cv/core/utils/yield'
import { pendingExecScript } from '@cv/core/workspace/exec'
import type { UIMessage } from 'ai'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { hasPendingTaskParts } from '../../lib/subagent'
import type { StreamDeltaOp, StreamExecutionArgs } from '../../validators/streams'
import { hasMessageScript } from '../messages'
import { dispatchLanguageModel, replayLanguageModel, restoreRejectedCalls } from '../tool/dispatchTransport'
import { type AppendStreamDeltaResult, computeStreamDelta, snapshotSyncedParts } from './deltas'
import { hasAwaitingApproval } from './engineApproval'
import { attachApprovalPreviews } from './engineApproval'
import { saveSessionLog } from './engineLog'
import { offloadLargeParts } from './engineOutput'
import { createStreamPatcher } from './enginePatches'
import type { PreparedStreamStep } from './engineSetup'
import { STEP_DEADLINE_GRACE_MS } from './engineWatchdog'
import { STEP_DEADLINE_REASON } from './engineWatchdog'
import { watchForStop } from './engineWatchdog'
import { collectRespondedApprovalNotes, insertApprovalNoteMessages } from './history'
import { assertProviderStepOutput, hasReplayableToolOutputSince } from './retry'
import { isPendingSleep } from './sleep'
import { toolStateSignature, withoutFileImageBytes } from './toolOutput'
import { stopWhenInactive } from './transformers'
import { resolveUsage } from './usage'

export class ProviderStreamFailure {
  constructor(
    readonly error: unknown,
    readonly hasOutput: boolean,
    readonly hasReplayableToolOutput: boolean,
    readonly aborted: boolean,
    readonly deadlineHit: boolean,
  ) {}
}

/** Allows the SDK to settle saved approvals without asking the provider for a new step. */
const approvalSettlementModel: LanguageModelV4 = {
  specificationVersion: 'v4',
  provider: 'corvori',
  modelId: 'approval-settlement',
  supportedUrls: {},
  doGenerate: async () => {
    throw new Error('Approval settlement is streaming only')
  },
  doStream: async () => ({
    stream: new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] })
        controller.enqueue({
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 0, text: 0, reasoning: 0 },
          },
        })
        controller.close()
      },
    }),
  }),
}

export async function consumeProviderStep(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: PreparedStreamStep,
  windowDeadline: number,
  approvalsOnly = false,
) {
  const [
    {
      InvalidToolInputError,
      readUIMessageStream,
      stepCountIs,
      streamText,
      toUIMessageStream,
    },
    {
      deduplicateToolCallIds,
      formatStreamWarnings,
      normalizeUnsupportedWarnings,
      stripProviderMetadata,
      trackGeneratedOutput,
      trackToolErrors,
    },
    { repairToolCall },
    { shellApprovalPolicy },
    { applyReasoningDurations, createReasoningTracker, trackReasoningTimings },
  ] = await Promise.all([
    import('ai'),
    import('./transformers'),
    import('../tool/repair'),
    import('../tool/shellApproval'),
    import('./reasoning'),
  ])

  const outputTracker = { hasOutput: false }
  const toolErrorTracker = { toolErrors: new Set<string>() }
  const reasoningTracker = createReasoningTracker()
  const offloadCache = new Map<string, unknown>()
  const fileCache = new Map<string, unknown>()
  const abortController = new AbortController()

  const stopWatcher = watchForStop(ctx, execution, abortController, {
    deadlineAt: windowDeadline + STEP_DEADLINE_GRACE_MS,
  })

  const initialMessage = {
    id: setup.output._id,
    role: setup.output.role,
    parts: setup.output.parts as UIMessage['parts'],
  } satisfies UIMessage

  const initialPartCount = initialMessage.parts.length
  const respondedApprovalNotes = collectRespondedApprovalNotes(
    initialMessage.parts,
  )
  const command = setup.stream.command
  const toolsDisabled = command.kind === 'compact'
    || command.kind === 'impersonate' // prettier-ignore
  const runtime = toolsDisabled ? undefined : setup.toolRuntime
  const tools = toolsDisabled ? undefined : setup.tools

  /** Everything a parts array needs before it can be persisted. */
  const prepareParts = async (parts: UIMessage['parts']) =>
    applyReasoningDurations(
      await offloadLargeParts(
        ctx,
        runtime ? restoreRejectedCalls(parts, runtime) : parts,
        {
          toolCache: offloadCache,
          fileCache,
          ...execution,
          messageId: setup.output._id,
          sessionId: setup.stream.sessionId,
          uploaderId: setup.stream.invokedBy,
        },
      ),
      reasoningTracker,
      initialPartCount,
    )

  let streamError: unknown
  let latestParts = initialMessage.parts
  let syncedParts = snapshotSyncedParts(initialMessage.parts)
  let lastToolStates = toolStateSignature(latestParts)
  let hasPatchedText = false
  const patches = createStreamPatcher(
    async (parts) => {
      const prepared = await prepareParts(parts)
      const ops = computeStreamDelta(syncedParts, prepared)
      if (ops && ops.length === 0) return true
      if (ops) {
        const result = await appendDelta(ctx, execution, syncedParts.length, ops)
        if (result === 'applied') {
          syncedParts = snapshotSyncedParts(prepared)
          stopWatcher.noteActivity()
          return true
        }
        if (result === 'rejected') return false
      }
      const applied = await patchMessage(ctx, execution, prepared)
      if (applied) {
        syncedParts = snapshotSyncedParts(prepared)
        stopWatcher.noteActivity()
      }
      return applied
    },
    abortController,
  )
  const startedAt = Date.now()
  const stopped = () => ({
    shouldContinue: null,
    hasOutput: {
      value: outputTracker.hasOutput,
      duration: Date.now() - startedAt,
      toolErrors: [...toolErrorTracker.toolErrors],
      warnings: [],
    },
  })
  try {
    const model = approvalsOnly
      ? approvalSettlementModel
      : toolsDisabled
      ? await replayLanguageModel(
        setup.resolved.languageModel,
        setup.toolReplay,
      )
      : runtime
      ? await dispatchLanguageModel(setup.resolved.languageModel, runtime)
      : setup.resolved.languageModel
    const result = streamText({
      model,
      system: setup.systemPrompt,
      allowSystemInMessages: true,
      messages: setup.messages,
      tools: tools && Object.keys(tools).length ? tools : undefined,
      toolChoice: setup.toolChoice,
      toolApproval: tools ? shellApprovalPolicy(tools) : undefined,
      stopWhen: stepCountIs(1),
      // Approved tools execute before the first provider call. Add their notes
      // once the SDK tool results exist, without disrupting the resume.
      prepareStep: approvalsOnly
        ? () => ({
          messages: [{ role: 'user', content: 'Settle the approved calls.' }],
        })
        : toolsDisabled
        ? undefined
        : ({ messages }) => ({
          messages: insertApprovalNoteMessages(
            messages,
            respondedApprovalNotes,
          ),
        }),
      maxRetries: 0,
      maxOutputTokens: setup.outputTokens,
      providerOptions: setup.resolved.providerOptions,
      reasoning: setup.resolved.reasoning,
      temperature: setup.resolved.temperature,
      topP: setup.resolved.topP,
      frequencyPenalty: setup.resolved.frequencyPenalty,
      presencePenalty: setup.resolved.presencePenalty,
      abortSignal: abortController.signal,
      onError: ({ error }) => {
        streamError ??= error
      },
      experimental_repairToolCall: tools
        ? async ({ toolCall, error }) =>
          InvalidToolInputError.isInstance(error)
            ? repairToolCall(toolCall)
            : null
        : undefined,
      experimental_transform: [
        normalizeUnsupportedWarnings,
        stripProviderMetadata,
        deduplicateToolCallIds,
        trackGeneratedOutput(outputTracker),
        trackToolErrors(toolErrorTracker),
        trackReasoningTimings(reasoningTracker),
        stopWhenInactive(abortController),
      ],
    })

    for await (const message of readUIMessageStream({
      message: initialMessage,
      stream: toUIMessageStream({
        stream: result.stream,
        tools,
        onError: setup.resolved.formatError,
      }),
      terminateOnError: true,
      onError: (error) => {
        streamError ??= error
      },
    })) {
      latestParts = approvalsOnly
        ? message.parts.filter((part, index) =>
          index < initialPartCount || part.type !== 'step-start'
        )
        : message.parts
      // Publish approval requests only after path details and previews are attached
      if (hasAwaitingApproval(latestParts)) continue
      // Tool state transitions bypass the throttle to avoid staleness
      const toolStates = toolStateSignature(latestParts)
      const firstText: boolean = !hasPatchedText
        && latestParts.some(
          (part, index) =>
            index >= initialPartCount
            && part.type === 'text'
            && part.text.length > 0,
        )
      patches.update(
        latestParts,
        firstText || toolStates !== lastToolStates,
      )
      hasPatchedText ||= firstText
      lastToolStates = toolStates
      if (patches.rejected || patches.failure) break
    }

    const duration = Date.now() - startedAt
    await patches.close()
    if (patches.rejected) return stopped()
    if (patches.failure) throw patches.failure.error

    if (abortController.signal.reason === STEP_DEADLINE_REASON) {
      throw new Error('Backend execution window elapsed')
    }
    if (streamError !== undefined) throw streamError

    latestParts = await prepareParts(latestParts)
    const awaitingApproval = hasAwaitingApproval(latestParts)
    const awaitingQuestions = hasPendingQuestions(latestParts)
    const awaitingTasks = hasPendingTaskParts(latestParts)
    const awaitingYield = hasPendingYield(latestParts)
    const awaitingSleep = latestParts.some(isPendingSleep)
    if (awaitingApproval) {
      latestParts = await attachApprovalPreviews(ctx, setup, latestParts)
    }
    await patchMessage(ctx, execution, latestParts)
    if (approvalsOnly) {
      return {
        shouldContinue: true,
        awaitingApproval,
        awaitingQuestions,
        awaitingTasks,
        awaitingYield,
        awaitingSleep,
        hasOutput: {
          value: false,
          duration,
          toolErrors: [...toolErrorTracker.toolErrors],
          warnings: [],
        },
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        titleText: undefined,
      }
    }

    const outputText = latestParts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('')

    const usage = await resolveUsage({
      usage: await result.usage,
      outputText,
    })

    const steps = await result.steps
    const lastStep = steps.at(-1)
    const finishReason = lastStep?.finishReason

    if (!latestParts.some(part => part.type === 'tool-browser')) {
      setup.requestLog.response = { parts: latestParts, usage, finishReason }
    }

    const needsSummaryText = command.kind === 'compact'
      && command.thresholdResume
    const hasExpectedOutput = needsSummaryText
      ? Boolean(lastStep?.text.trim())
      : outputTracker.hasOutput
    // Settle length limits with usage even if the provider emitted no text.
    const truncated = finishReason === 'length'
    if (!truncated) assertProviderStepOutput(hasExpectedOutput, finishReason)

    const needsTitle = setup.needsTitle && !truncated && finishReason !== 'error'
    const titleText = needsTitle && lastStep && !hasMessageScript(lastStep.text)
      ? truncateTitleExcerpt(lastStep.text.trim())
      : ''

    return {
      ...(truncated && { truncated }),
      shouldContinue: !toolsDisabled
        && (finishReason === 'tool-calls' || awaitingSleep
          || latestParts.some(pendingExecScript)),
      titleText: titleText || undefined,
      awaitingApproval,
      awaitingQuestions,
      awaitingTasks,
      awaitingYield,
      awaitingSleep,
      hasOutput: {
        value: outputTracker.hasOutput,
        duration,
        toolErrors: [...toolErrorTracker.toolErrors],
        warnings: [
          ...setup.clipWarnings,
          ...(setup.stream.omitActiveMedia
            ? ['The provider rejected the media. Continued with attachment references.']
            : []),
          ...formatStreamWarnings((await result.warnings) ?? []),
        ],
      },
      usage,
    }
  } catch (error) {
    await patches.close()
    if (patches.rejected) return stopped()
    latestParts = await prepareParts(latestParts).catch(() =>
      latestParts.map(withoutFileImageBytes)
    )

    await tryPatchMessage(ctx, execution, latestParts)
    await saveSessionLog(ctx, execution, setup.requestLog)

    throw new ProviderStreamFailure(
      patches.failure ? patches.failure.error : (streamError ?? error),
      outputTracker.hasOutput,
      hasReplayableToolOutputSince(latestParts, initialPartCount),
      abortController.signal.aborted,
      abortController.signal.reason === STEP_DEADLINE_REASON,
    )
  } finally {
    stopWatcher.dispose()
  }
}

export async function appendDelta(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  baseLength: number,
  ops: StreamDeltaOp[],
): Promise<AppendStreamDeltaResult> {
  return ctx.runMutation(internal.streams._appendDelta, {
    ...execution,
    baseLength,
    ops,
  })
}

export async function patchMessage(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  parts: UIMessage['parts'],
): Promise<boolean> {
  return ctx.runMutation(internal.streams._patchMessage, {
    ...execution,
    parts,
  })
}

export async function tryPatchMessage(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  parts: UIMessage['parts'],
) {
  try {
    await patchMessage(ctx, execution, parts)
  } catch {
    // no-op
  }
}
