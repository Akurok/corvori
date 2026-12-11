import { errorMessageChain } from '@cv/core/utils/errors'

import { createProviderErrorRedactor } from './errorRedaction'

const MAX_MESSAGE_LENGTH = 2_000
const STATUS_MESSAGES: Record<number, string> = {
  401: 'The provider could not authenticate the request.',
  402: 'The provider rejected the request due to a billing limit.',
  403: 'The provider denied the request.',
  413: 'The provider rejected the request as too large.',
  429: 'The provider rate limit was reached.',
  503: 'The provider is temporarily unavailable.',
  504: 'The provider request timed out.',
}

/** Formats errors for chat and retry notices using credentials from this model. */
export function createProviderErrorFormatter(apiKey?: string) {
  const { redact, trackCredentials } = createProviderErrorRedactor(apiKey)

  function formatError(error: unknown): string {
    const { message, code } = providerErrorDetails(error)
    const text = message ?? STATUS_MESSAGES[code ?? 0]
      ?? 'The provider request failed.'
    const safeText = redact(text)
    const preview = safeText.length > MAX_MESSAGE_LENGTH
      ? `${safeText.slice(0, MAX_MESSAGE_LENGTH - 3).trimEnd()}...`
      : safeText
    return code === undefined ? preview : `${preview}\nError code: ${code}`
  }

  return { formatError, trackCredentials }
}

function providerErrorDetails(error: unknown) {
  const outer = record(error)
  // SDK error data holds the HTTP envelope or the streamed error payload.
  const data = record(outer?.data)
  const payload = record(data?.error) ?? data ?? record(outer?.error) ?? outer
  const metadata = record(payload?.metadata)
  const raw = metadata?.raw
  const code = errorCode(outer?.statusCode) ?? errorCode(payload?.code)
    ?? errorCode(outer?.code)
  const sdkMessage = readMessage(outer?.message)
  const providerMessage = readMessage(payload?.message)
  const detail = rawMessage(raw)
  if (detail) {
    const provider = readMessage(metadata?.provider_name)
    return { message: provider ? `[${provider}] ${detail}` : detail, code }
  }
  // Avoid using an SDK message that interpolated an unrecognized raw payload.
  if (raw !== undefined) return { message: providerMessage, code }
  const message = (payload !== outer || code !== undefined)
    ? sdkMessage ?? providerMessage
    : readMessage(errorMessageChain(error))
  return { message, code }
}

function rawMessage(raw: unknown, depth = 0): string | undefined {
  if (depth > 4) return
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!/^[{["]/.test(text)) return readMessage(text)
    try {
      return rawMessage(JSON.parse(text), depth + 1)
    } catch {
      return readMessage(text)
    }
  }
  const value = record(raw)
  if (!value) return
  return rawMessage(value.error, depth + 1)
    ?? readMessage(value.message) ?? readMessage(value.detail)
}

function readMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (
    !text
    || /^(?:\{|\[\s*["{\]]|<\/?(?:!doctype|html|head|body|xml)\b)/i.test(text)
  ) return
  const stack = text.search(/\n[ \t]*at [^\n]+:\d+:\d+\)?(?:\r?\n|$)/)
  return stack < 0 ? text : text.slice(0, stack).trimEnd()
}

function errorCode(value: unknown): number | undefined {
  const code = typeof value === 'string' && /^\d{3}$/.test(value)
    ? Number(value)
    : value
  if (
    typeof code === 'number' && Number.isInteger(code) && code >= 400
    && code < 600
  ) return code
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
}
