type JsonRecord = Record<string, unknown>
type JsonContainer = JsonRecord | unknown[]

const MAX_JSON_TEXT_LENGTH = 256 * 1024
const MAX_COMPARE_DEPTH = 64

export function isJsonRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isJsonContainer(value: unknown): value is JsonContainer {
  return Array.isArray(value) || isJsonRecord(value)
}

/** Parses one bounded JSON object or array while preserving other text. */
export function parseResultJson(text: string): JsonContainer | undefined {
  if (text.length > MAX_JSON_TEXT_LENGTH) return
  const first = text.trimStart()[0]
  if (first !== '{' && first !== '[') return

  try {
    const value: unknown = JSON.parse(text)
    if (isJsonContainer(value)) return value
  } catch {
    // Keep malformed or partial JSON as literal output.
  }
}

/** Compares parsed result text without changing object keys or array order. */
export function sameResultJson(left: unknown, right: unknown, depth = 0): boolean {
  if (left === right) return true
  if (depth >= MAX_COMPARE_DEPTH) return false

  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length
      && left.every((value, index) => sameResultJson(value, right[index], depth + 1))
  }
  if (!isJsonRecord(left) || !isJsonRecord(right)) return false

  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length
    && keys.every((key) =>
      Object.hasOwn(right, key) && sameResultJson(left[key], right[key], depth + 1)
    )
}
