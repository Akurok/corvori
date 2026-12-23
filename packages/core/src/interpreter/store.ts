import { limitError } from '../limit-errors'
import { MAX_ENVIRONMENT_BYTES, MAX_ENVIRONMENT_KEYS } from '../limits'
import { serializedSize } from '../utils/size'
import type { JsonValue, VariableStore } from './types'

/** Why this environment is over its caps, or null when it fits. */
export function environmentCapError(
  environment: Record<string, unknown>,
): string | null {
  if (Object.keys(environment).length > MAX_ENVIRONMENT_KEYS) {
    return limitError('environmentKeys')
  }
  if (serializedSize(environment) > MAX_ENVIRONMENT_BYTES) {
    return limitError('environmentBytes')
  }
  return null
}

export function createVariableStore(
  initial: Record<string, JsonValue> = {},
): VariableStore {
  const data: Record<string, JsonValue> = Object.assign(
    Object.create(null),
    initial,
  )
  const entrySizes = new Map<string, number | null>()
  let serializedCount = 0
  let entriesBytes = 0
  let dirty = false

  for (const [key, value] of Object.entries(data)) {
    const size = entrySerializedSize(key, value)
    entrySizes.set(key, size)
    if (size !== null) {
      serializedCount++
      entriesBytes += size
    }
  }

  return {
    get(key) {
      return data[key]
    },
    set(key, value) {
      const had = entrySizes.has(key)
      const nextKeyCount = had ? entrySizes.size : entrySizes.size + 1
      if (nextKeyCount > MAX_ENVIRONMENT_KEYS) {
        throw new Error(limitError('environmentKeys'))
      }

      const previousSize = entrySizes.get(key) ?? null
      const nextSize = entrySerializedSize(key, value)
      const nextCount = serializedCount
        - (previousSize !== null ? 1 : 0)
        + (nextSize !== null ? 1 : 0)
      const nextBytes = entriesBytes - (previousSize ?? 0) + (nextSize ?? 0)

      // The evaluator catches this, so the expression yields nothing and the
      // rest of the message still renders
      if (objectSerializedSize(nextCount, nextBytes) > MAX_ENVIRONMENT_BYTES) {
        throw new Error(limitError('environmentBytes'))
      }

      data[key] = value
      entrySizes.set(key, nextSize)
      serializedCount = nextCount
      entriesBytes = nextBytes
      dirty = true
    },
    toRecord() {
      return { ...data }
    },
    isDirty() {
      return dirty
    },
    markClean() {
      dirty = false
    },
  }
}

function entrySerializedSize(key: string, value: unknown): number | null {
  const encodedValue = JSON.stringify(value)
  if (encodedValue === undefined) return null
  return JSON.stringify(key).length + 1 + encodedValue.length
}

function objectSerializedSize(count: number, entriesBytes: number): number {
  return count === 0 ? 2 : 2 + entriesBytes + (count - 1)
}
