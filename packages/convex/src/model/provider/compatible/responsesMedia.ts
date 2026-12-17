import type { LanguageModelV4FilePart, LanguageModelV4Message } from '@ai-sdk/provider'
import { convertToBase64 } from '@ai-sdk/provider-utils'
import { embeddedAudioFormat, isAttachmentClip } from '@cv/core/attachment-embedding'
import type { LanguageModel } from 'ai'

import { withMiddleware } from '../modelMiddleware'
import type { ProviderRequestTransform } from '../request'

const inlineFile = /^data:([^;,]+);base64,/

/** Carries inline clips through the SDK's generic file serialization. */
export function withCompatibleResponsesMedia(model: LanguageModel) {
  return withMiddleware(model, {
    specificationVersion: 'v3',
    transformParams: async ({ params }) => ({
      ...params,
      prompt: params.prompt.map(serializeUserClips),
    }),
  })
}

function serializeUserClips(message: LanguageModelV4Message) {
  if (message.role !== 'user') return message
  const content = message.content.map((part) =>
    part.type === 'file' ? serializeClip(part) : part
  )
  return { ...message, content }
}

function serializeClip(part: LanguageModelV4FilePart): LanguageModelV4FilePart {
  const { mediaType, data } = part
  if (!isAttachmentClip(mediaType)) return part
  const url = data.type === 'data'
    ? new URL(`data:${mediaType};base64,${convertToBase64(data.data)}`)
    : data.type === 'url' && inlineFile.test(data.url.href)
    ? data.url
    : undefined
  if (!url) return part
  return {
    ...part,
    mediaType: 'application/octet-stream',
    data: { type: 'url', url },
  }
}

/** Adapts the SDK's serialized inline clips to the Responses media fields. */
export const compatibleResponsesRequest: ProviderRequestTransform = async (
  body,
  parameters,
) => {
  const input = Array.isArray(body.input)
    ? body.input.map(translateUserMedia)
    : body.input
  return { ...body, input, ...parameters }
}

function translateUserMedia(message: unknown) {
  if (!message || typeof message !== 'object') return message
  if (!('role' in message) || message.role !== 'user') return message
  if (!('content' in message) || !Array.isArray(message.content)) return message
  return { ...message, content: message.content.map(translateFile) }
}

function translateFile(part: unknown) {
  if (!part || typeof part !== 'object') return part
  if (!('type' in part) || part.type !== 'input_file') return part
  const data = 'file_url' in part
    ? part.file_url
    : 'file_data' in part
    ? part.file_data
    : undefined
  if (typeof data !== 'string') return part

  const file = inlineFile.exec(data)
  if (!file || !isAttachmentClip(file[1])) return part
  const format = embeddedAudioFormat(file[1])
  if (format) {
    return {
      type: 'input_audio',
      input_audio: { data: data.slice(file[0].length), format },
    }
  }
  return { type: 'input_video', video_url: data }
}
