import { SaxesParser } from 'saxes'

import { detectAttachmentAudio } from './attachment-audio'
import { hasMp4Signature, hasWebmSignature } from './attachment-video'
import { readImageHeader } from './image-header'
import { isKnownTextMediaType, isTextFilename } from './workspace/files'

export const ATTACHMENT_ANALYSIS_BYTES = 256 * 1024
export const BINARY_ATTACHMENT_TYPE = 'application/octet-stream'

const rasterTypes: Readonly<Record<string, string>> = {
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}
const svgType = 'image/svg+xml'
const textType = 'text/plain'
const videoTypes = ['video/mp4', 'video/webm']
const imageTypes = [...Object.values(rasterTypes), svgType]

export type AttachmentKind = 'image' | 'video' | 'text' | 'file'

export type AttachmentAnalysis = {
  mediaType: string
  kind: AttachmentKind
  imageDimensions?: { width: number; height: number }
}

type AttachmentSource = {
  size: number
  read: (start: number, end: number) => Promise<Uint8Array>
}

/** Maps canonical MIME types to the preview supported for a chat upload. */
export function attachmentKind(mediaType: string): AttachmentKind {
  if (imageTypes.includes(mediaType)) return 'image'
  if (videoTypes.includes(mediaType)) return 'video'
  return isKnownTextMediaType(mediaType) ? 'text' : 'file'
}

/** Inspects bounded file headers using the same rules in both upload runtimes. */
export async function analyzeAttachment(
  source: AttachmentSource,
  filename: string,
): Promise<AttachmentAnalysis> {
  const end = Math.min(source.size, ATTACHMENT_ANALYSIS_BYTES)
  const bytes = end ? await source.read(0, end) : new Uint8Array()
  const image = readImageHeader(bytes)

  const rasterType = image?.type && rasterTypes[image.type]
  if (rasterType) {
    return {
      kind: 'image',
      mediaType: rasterType,
      imageDimensions: image.imageDimensions,
    }
  }

  if (hasMp4Signature(bytes)) return { kind: 'video', mediaType: 'video/mp4' }
  if (hasWebmSignature(bytes)) return { kind: 'video', mediaType: 'video/webm' }
  const audioType = await detectAttachmentAudio(bytes, (offset) =>
    offset + 4 <= source.size ? source.read(offset, offset + 4) : Promise.resolve(new Uint8Array())
  )
  if (audioType) return { kind: 'file', mediaType: audioType }

  const partial = end < source.size
  const sample = readTextSample(bytes, partial)
  const svgSample = sample ?? readUtf16XmlSample(bytes, partial)

  if (svgSample !== undefined && isSvg(svgSample)) {
    return { kind: 'image', mediaType: svgType }
  }
  const namelessText = !filename.trim() && !!sample
  if (sample !== undefined && (isTextFilename(filename) || namelessText)) {
    return { kind: 'text', mediaType: textType }
  }

  return { kind: 'file', mediaType: BINARY_ATTACHMENT_TYPE }
}

function readTextSample(bytes: Uint8Array, partial: boolean) {
  const binary = bytes.some((byte) => byte < 9 || (byte > 13 && byte < 32))
  if (binary) return
  return decodeSample(bytes, partial, 'utf-8')
}

function readUtf16XmlSample(bytes: Uint8Array, partial: boolean) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeSample(bytes, partial, 'utf-16le')
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeSample(bytes, partial, 'utf-16be')
  }
}

function decodeSample(bytes: Uint8Array, partial: boolean, encoding: string) {
  try {
    // A partial sample can end in the middle of a UTF-8 character.
    return new TextDecoder(encoding, { fatal: true }).decode(bytes, {
      stream: partial,
    })
  } catch {
    return undefined
  }
}

function isSvg(sample: string) {
  if (!sample.trimStart().startsWith('<')) return false
  const parser = new SaxesParser({ xmlns: true })
  const rootFound = new Error()
  let svg = false

  parser.on('opentag', ({ local, uri }) => {
    svg = local === 'svg' && uri === 'http://www.w3.org/2000/svg'
    throw rootFound
  })
  try {
    parser.write(sample)
  } catch (error) {
    return error === rootFound && svg
  }

  return false
}
