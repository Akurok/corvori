const MIN_BASE64_BINARY_CHARS = 1024
const BASE64_CHAR = '[A-Za-z0-9+/_-]'

// V8 can exhaust its regex stack on large runs matched with {1024,}.
const BASE64_PAYLOAD = `${BASE64_CHAR}{${MIN_BASE64_BINARY_CHARS}}${BASE64_CHAR}*={0,2}`
const DATA_URL_BASE64_PATTERN = new RegExp(
  `(data:[^,;]+(?:;[^,;]+)*;base64,)(${BASE64_PAYLOAD})`,
  'g',
)
const CLIP_DATA_URL_PATTERN = /^(data:(?:audio|video)\/[^,;]+;base64,)(.*)$/
const BASE64_BINARY_PATTERN = new RegExp(
  `(?<!${BASE64_CHAR})(${BASE64_PAYLOAD})(?!${BASE64_CHAR})`,
  'g',
)

/** Redacts large binary payloads in the diagnostic copy of a provider body. */
export function omitLargeStrings(value: unknown): unknown {
  if (typeof value === 'string') return omitBinaryData(value)
  if (Array.isArray(value)) return value.map(omitLargeStrings)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, val]) => [
        key,
        key === 'input_audio' ? omitAudioPayload(val) : omitLargeStrings(val),
      ]),
    )
  }
  return value
}

function omitAudioPayload(value: unknown) {
  if (
    value && typeof value === 'object' && 'data' in value
    && typeof value.data === 'string'
  ) {
    return { ...value, data: formatBinaryOmission(value.data.length) }
  }
  return omitLargeStrings(value)
}

function omitBinaryData(value: string) {
  if (value.length < MIN_BASE64_BINARY_CHARS && !value.startsWith('data:')) {
    return value
  }
  return value
    .replace(
      CLIP_DATA_URL_PATTERN,
      (_, prefix: string, data: string) =>
        `${prefix}${formatBinaryOmission(data.length)}`,
    )
    .replace(
      DATA_URL_BASE64_PATTERN,
      (_, prefix: string, data: string) =>
        `${prefix}${formatBinaryOmission(data.length)}`,
    )
    .replace(BASE64_BINARY_PATTERN,
      (data: string) =>
        isLikelyBase64Binary(data) ? formatBinaryOmission(data.length) : data)
}

function isLikelyBase64Binary(value: string) {
  const padding = value.match(/=+$/)?.[0].length ?? 0
  return (value.length - padding) % 4 !== 1
}

function formatBinaryOmission(length: number) {
  return `[omitted binary data ${length} chars]`
}

/** Serializes a redacted diagnostic payload as compact JSON. */
export function serializePayloadLog(value: unknown) {
  return JSON.stringify(omitLargeStrings(value))
}

/** Writes a redacted diagnostic log without interrupting the provider step. */
export async function writePayloadLog(
  value: unknown,
  write: (body: string) => void | Promise<void>,
) {
  try {
    await write(serializePayloadLog(value))
  } catch {
    console.warn('Could not write provider payload log')
  }
}
