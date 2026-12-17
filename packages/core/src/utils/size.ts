type BufferLike = {
  byteLength?: (value: string, encoding?: string) => number
}

const nodeBuffer = (globalThis as { Buffer?: BufferLike }).Buffer
// Bun 1.3.14 counts lone surrogates as two bytes instead of three.
const bufferByteLength = nodeBuffer?.byteLength?.('\uD800', 'utf8') === 3
  ? nodeBuffer.byteLength
  : undefined

/** Counts UTF-8 bytes directly from UTF-16 code units without allocating. */
export function utf8ByteLengthFallback(text: string): number {
  let bytes = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else {
        // Unpaired high surrogates encode as U+FFFD (3 UTF-8 bytes).
        bytes += 3
      }
    } else {
      // Other BMP characters and unpaired low surrogates encode as 3 UTF-8 bytes.
      bytes += 3
    }
  }
  return bytes
}

/** Computes the UTF-8 byte length of a string without allocating a Uint8Array. */
export function utf8ByteLength(text: string): number {
  if (bufferByteLength) {
    return bufferByteLength(text, 'utf8')
  }
  return utf8ByteLengthFallback(text)
}

export function serializedSize(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0
}

/** Formats a byte count with binary units for compact UI labels. */
export function formatByteLength(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

/**
 * Groups parts into segments, the same way long streaming turns are split.
 * Callers are responsible for rejecting parts that exceed the budget.
 *
 * Always returns at least one chunk.
 */
export function splitParts(parts: unknown[], budget: number): unknown[][] {
  const chunks: unknown[][] = [[]]
  let size = 0

  for (const part of parts) {
    const partSize = serializedSize(part)
    const current = chunks[chunks.length - 1]

    if (current.length > 0 && size + partSize > budget) {
      chunks.push([part])
      size = partSize
      continue
    }

    current.push(part)
    size += partSize
  }

  return chunks
}
