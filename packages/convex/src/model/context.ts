import { sha256 } from '@cv/core/sha256'

const MAX_TOKEN_CACHE_ENTRIES = 512
const SHORT_CACHE_KEY_MAX_CHARS = 128

let tokenizer: ReturnType<typeof loadTokenizer> | undefined
const tokenCountCache = new Map<string, number>()

function getTokenizer() {
  return (tokenizer ??= loadTokenizer())
}

async function loadTokenizer() {
  const [{ Tiktoken }, { default: cl100k_base }] = await Promise.all([
    import('js-tiktoken/lite'),
    import('js-tiktoken/ranks/cl100k_base'),
  ])
  return new Tiktoken(cl100k_base)
}

/** Computes exact UTF-8 byte length as a byte-level BPE token upper bound. */
export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

async function tokenCacheKey(text: string) {
  return text.length <= SHORT_CACHE_KEY_MAX_CHARS
    ? `s:${text}`
    : `h:${text.length}:${await sha256(text)}`
}

function readCachedTokens(key: string) {
  const cached = tokenCountCache.get(key)
  if (cached === undefined) return undefined
  tokenCountCache.delete(key)
  tokenCountCache.set(key, cached)
  return cached
}

function writeCachedTokens(key: string, count: number) {
  tokenCountCache.set(key, count)
  if (tokenCountCache.size > MAX_TOKEN_CACHE_ENTRIES) {
    const oldest = tokenCountCache.keys().next().value
    if (oldest !== undefined) tokenCountCache.delete(oldest)
  }
}

export async function estimateTokens(text: string): Promise<number> {
  if (!text) return 0
  const key = await tokenCacheKey(text)
  const cached = readCachedTokens(key)
  if (cached !== undefined) return cached

  const count = (await getTokenizer()).encode(text, [], []).length
  writeCachedTokens(key, count)
  return count
}

/** Retains the most recent text within the approximate token budget. */
export async function tailTokens(text: string, limit: number): Promise<string> {
  return sliceTokens(text, limit, 'tail')
}

/** Retains the first text within the approximate token budget. */
export async function headTokens(text: string, limit: number): Promise<string> {
  return sliceTokens(text, limit, 'head')
}

async function sliceTokens(text: string, limit: number, direction: 'head' | 'tail') {
  if (limit <= 0) return ''
  if (utf8ByteLength(text) <= limit) return text
  const tokenizer = await getTokenizer()
  const tokens = tokenizer.encode(text, [], [])
  if (tokens.length <= limit) return text
  return direction === 'head'
    ? tokenizer.decode(tokens.slice(0, limit)).replace(/\uFFFD+$/, '')
    : tokenizer.decode(tokens.slice(-limit)).replace(/^\uFFFD+/, '')
}
