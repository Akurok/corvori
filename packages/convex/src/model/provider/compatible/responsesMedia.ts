import { embeddedAudioFormat, isAttachmentClip } from '@cv/core/attachment-embedding'

import type { ProviderRequestTransform } from '../request'

/** Adapts the SDK's inline files to the Responses media fields. */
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
  if (!('file_data' in part) || typeof part.file_data !== 'string') return part

  const file = /^data:([^;,]+);base64,/.exec(part.file_data)
  if (!file || !isAttachmentClip(file[1])) return part
  const format = embeddedAudioFormat(file[1])
  if (format) {
    return {
      type: 'input_audio',
      input_audio: { data: part.file_data.slice(file[0].length), format },
    }
  }
  return { type: 'input_video', video_url: part.file_data }
}
