export const MAX_BUFFER_CHARS = 1_000_000
// Coalesce tiny tail writes so character-by-character output stays compact.
const COALESCE_CHUNK_CHARS = 4_096
const COMPACT_MIN_HEAD = 64

export type ChunkListener = (chunk: string) => void

export type RingSnapshot = { text: string; start: number; end: number }

export type RingSubscription = {
  initial: RingSnapshot
  unsubscribe: () => void
}

/**
 * Scrollback buffer addressed by absolute character offsets to let readers
 * detect gaps after the head is dropped.
 */
export class OutputRing {
  private chunks: string[] = []
  private head = 0
  private headTrim = 0
  private totalLength = 0
  private startOffset = 0
  private listeners = new Set<ChunkListener>()

  get endOffset(): number {
    return this.startOffset + this.totalLength
  }

  append(text: string) {
    if (text.length > 0) {
      this.pushText(text)
      if (this.totalLength > MAX_BUFFER_CHARS) {
        this.dropHead(this.totalLength - MAX_BUFFER_CHARS)
      }
    }
    for (const listener of this.listeners) listener(text)
  }

  read(from: number, limit?: number): RingSnapshot {
    const bufferEnd = this.endOffset
    const start = Math.min(Math.max(from, this.startOffset), bufferEnd)
    const end = Math.min(bufferEnd, start + (limit ?? this.totalLength))
    if (start === end) return { text: '', start, end }
    return {
      text: this.sliceRange(start - this.startOffset, end - this.startOffset),
      start,
      end,
    }
  }

  subscribe(from: number, onChunk: ChunkListener): RingSubscription {
    const initial = this.read(from)
    this.listeners.add(onChunk)
    return { initial, unsubscribe: () => this.listeners.delete(onChunk) }
  }

  private pushText(text: string) {
    if (text.length >= MAX_BUFFER_CHARS) {
      this.startOffset += this.totalLength + text.length - MAX_BUFFER_CHARS
      this.chunks = [text.slice(text.length - MAX_BUFFER_CHARS)]
      this.head = 0
      this.headTrim = 0
      this.totalLength = MAX_BUFFER_CHARS
      return
    }

    const lastIndex = this.chunks.length - 1
    if (lastIndex >= this.head) {
      const last = this.chunks[lastIndex]!
      const trim = lastIndex === this.head ? this.headTrim : 0
      if (last.length - trim + text.length <= COALESCE_CHUNK_CHARS) {
        this.chunks[lastIndex] = (trim > 0 ? last.slice(trim) : last) + text
        if (trim > 0) this.headTrim = 0
        this.totalLength += text.length
        return
      }
    }

    this.chunks.push(text)
    this.totalLength += text.length
  }

  private dropHead(excess: number) {
    this.startOffset += excess
    this.totalLength -= excess
    let remaining = excess
    while (remaining > 0) {
      const available = this.chunks[this.head]!.length - this.headTrim
      if (remaining >= available) {
        remaining -= available
        this.head++
        this.headTrim = 0
      } else {
        this.headTrim += remaining
        remaining = 0
      }
    }
    if (this.head >= COMPACT_MIN_HEAD && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head)
      this.head = 0
    }
  }

  private sliceRange(relStart: number, relEnd: number): string {
    return relStart > this.totalLength / 2
      ? this.sliceFromTail(relStart, relEnd)
      : this.sliceFromHead(relStart, relEnd)
  }

  private sliceFromHead(relStart: number, relEnd: number): string {
    let offset = 0
    const parts: string[] = []
    for (let i = this.head; i < this.chunks.length && offset < relEnd; i++) {
      const raw = this.chunks[i]!
      const trim = i === this.head ? this.headTrim : 0
      const len = raw.length - trim
      const chunkEnd = offset + len
      if (chunkEnd > relStart) {
        const from = trim + Math.max(0, relStart - offset)
        const to = trim + Math.min(len, relEnd - offset)
        parts.push(from === 0 && to === raw.length ? raw : raw.slice(from, to))
      }
      offset = chunkEnd
    }
    return parts.length === 1 ? parts[0]! : parts.join('')
  }

  private sliceFromTail(relStart: number, relEnd: number): string {
    let offset = this.totalLength
    const parts: string[] = []
    for (let i = this.chunks.length - 1; i >= this.head && offset > relStart; i--) {
      const raw = this.chunks[i]!
      const trim = i === this.head ? this.headTrim : 0
      const len = raw.length - trim
      const chunkStart = offset - len
      if (chunkStart < relEnd) {
        const from = trim + Math.max(0, relStart - chunkStart)
        const to = trim + Math.min(len, relEnd - chunkStart)
        parts.push(from === 0 && to === raw.length ? raw : raw.slice(from, to))
      }
      offset = chunkStart
    }
    parts.reverse()
    return parts.length === 1 ? parts[0]! : parts.join('')
  }
}
