'use node'

import type { LanguageModelV4Prompt, LanguageModelV4StreamPart, LanguageModelV4ToolCall } from '@ai-sdk/provider'
import * as ToolNames from '@cv/core/tool-names'
import { isExecTool } from '@cv/core/workspace/exec'
import type { LanguageModel, LanguageModelMiddleware, UIMessage } from 'ai'

import { extractErrorMessage } from '../../errors'
import { placeFileImagesInPrompt } from './fileImageTransport'
import { missingToolMessage } from './lookupErrors'
import { findToolName, providerToolName, sameDefinition } from './manifest'
import type { SessionTools, ToolReplay } from './sessionTools'

/** Keeps provider contracts frozen and checks direct calls before SDK validation. */
export async function dispatchLanguageModel(
  model: LanguageModel,
  runtime: SessionTools,
) {
  return wrapToolTransport(model, dispatchMiddleware(runtime))
}

/** Uses the chat definitions and discards any tool calls returned by an operation. */
export async function replayLanguageModel(
  model: LanguageModel,
  replay: ToolReplay,
) {
  return wrapToolTransport(model, {
    ...replayMiddleware(replay),
    wrapStream: async ({ doStream }) => {
      const response = await doStream()
      const stream = response.stream.pipeThrough(
        new TransformStream<
          LanguageModelV4StreamPart,
          LanguageModelV4StreamPart
        >({
          transform(chunk, controller) {
            if (!chunk.type.startsWith('tool-')) controller.enqueue(chunk)
          },
        }),
      )
      return { ...response, stream }
    },
  })
}

async function wrapToolTransport(
  model: LanguageModel,
  middleware: LanguageModelMiddleware,
) {
  if (typeof model === 'string') {
    throw new Error('Tool transport requires a resolved language model')
  }
  const { wrapLanguageModel } = await import('ai')
  return wrapLanguageModel({ model, middleware })
}

function replayMiddleware(replay: ToolReplay): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    transformParams: async ({ params, model }) => ({
      ...params,
      tools: replay.wireDefinitions.map((definition) => ({
        type: 'function' as const,
        name: definition.name,
        description: definition.description,
        inputSchema: JSON.parse(definition.inputSchema),
      })),
      prompt: restoreProviderToolNames(
        placeFileImagesInPrompt(params.prompt, model.provider),
      ),
    }),
  }
}

function dispatchMiddleware(runtime: SessionTools): LanguageModelMiddleware {
  return {
    ...replayMiddleware(runtime),
    wrapGenerate: async ({ doGenerate }) => {
      const response = await doGenerate()
      const content = await Promise.all(
        response.content.map((part) =>
          part.type === 'tool-call' ? routeToolCall(part, runtime) : part
        ),
      )
      return { ...response, content }
    },
    wrapStream: async ({ doStream }) => {
      const response = await doStream()
      return {
        ...response,
        stream: response.stream.pipeThrough(dispatchStream(runtime)),
      }
    },
  }
}

function dispatchStream(runtime: SessionTools) {
  const suppressed = new Set<string>()
  return new TransformStream<
    LanguageModelV4StreamPart,
    LanguageModelV4StreamPart
  >({
    async transform(chunk, controller) {
      const toolStart = chunk.type === 'tool-input-start'
      if (
        toolStart && (
          needsRouting(chunk.toolName, runtime)
          || routedName(chunk.toolName, runtime) !== chunk.toolName
        )
      ) {
        suppressed.add(chunk.id)
        return
      }
      const inputChunk = chunk.type === 'tool-input-delta'
        || chunk.type === 'tool-input-end'
      if (inputChunk && suppressed.has(chunk.id)) return
      controller.enqueue(
        chunk.type === 'tool-call'
          ? await routeToolCall(chunk, runtime)
          : chunk,
      )
    },
  })
}

function needsRouting(name: string, runtime: SessionTools) {
  if (!runtime.wireDefinitions.some(entry => entry.name === name)) return true
  if (isExecTool(name)) return runtime.current.names.length === 0
  return !sameDefinition(
    runtime.frozen.definitions?.find(entry =>
      providerToolName(entry.name) === name
    ),
    runtime.current.definitions?.find(entry =>
      providerToolName(entry.name) === name
    ),
  )
}

function routedName(alias: string, runtime: SessionTools) {
  return findToolName(runtime.current, alias) ?? alias
}

/** Keeps recorded targets distinct internally while replaying their original aliases. */
function restoreProviderToolNames(
  prompt: LanguageModelV4Prompt,
): LanguageModelV4Prompt {
  return prompt.map(message => {
    if (message.role !== 'assistant' && message.role !== 'tool') return message
    const content = message.content.map(part => {
      if (part.type !== 'tool-call' && part.type !== 'tool-result') return part
      return { ...part, toolName: providerToolName(part.toolName) }
    })
    return { ...message, content } as typeof message
  })
}

async function routeToolCall(
  call: LanguageModelV4ToolCall,
  runtime: SessionTools,
) {
  const name = call.toolName
  try {
    if (isExecTool(name)) {
      if (needsRouting(name, runtime)) throw new Error('No tools are enabled')
      return call
    }
    const target = findToolName(runtime.current, name)
    if (!target) throw new Error(missingToolMessage(name, runtime.frozen))
    if (needsRouting(name, runtime)) {
      throw new Error(
        'Native tool is unavailable or changed. Call info for its current schema. If enabled, call it by name inside exec (e.g. tools.tool_name(args)).',
      )
    }
    await runtime.assertAccess(target)
    return target === name ? call : { ...call, toolName: target }
  } catch (cause) {
    runtime.rejectedCalls.set(call.toolCallId, {
      name: findToolName(runtime.frozen, name) ?? name,
      input: rejectedInput(call.input),
    })
    return {
      ...call,
      toolName: ToolNames.DISPATCH_ERROR_TOOL,
      input: JSON.stringify({ error: extractErrorMessage(cause) }),
    }
  }
}

function rejectedInput(input: string): unknown {
  try {
    return JSON.parse(input)
  } catch {
    return input
  }
}

/** Stores rejected calls under the name the provider originally requested. */
export function restoreRejectedCalls(
  parts: UIMessage['parts'],
  runtime: SessionTools,
): UIMessage['parts'] {
  return parts.map((part) => {
    if (part.type !== `tool-${ToolNames.DISPATCH_ERROR_TOOL}`) return part
    const call = runtime.rejectedCalls.get(part.toolCallId)
    return call
      ? { ...part, type: `tool-${call.name}`, input: call.input }
      : part
  })
}
