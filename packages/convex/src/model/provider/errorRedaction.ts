const REDACTED = '...'

// Match credential fields while leaving ordinary references to keys and tokens alone.
const CREDENTIAL_FIELDS =
  /(?:^|[-_])(?:api[-_]?key|authorization|cookie|(?:access|auth|refresh|session|bearer)[-_]?token|(?:client[-_]?)?secret|password|token)$/i

const LABELED_SECRET =
  /\b((?:[\w-]*[-_])?(?:api[-_]key|apikey|access[-_]token|auth[-_]token|refresh[-_]token|client[-_]secret|password|token|secret|signature|x-amz-credential)["']?\s*(?:=\s*|:\s*(?=["'])))("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&#"',;<>\])}]+)/gi
const AUTH_VALUE =
  /\b(Bearer|Basic)(\s+)(?=[\w.~+/=-]*(?:[\d_~+/=-]|\.[\w~+/=-]))[\w.~+/=-]{7,}[\w~+/=-]/gi
const AUTH_HEADER_VALUE =
  /(\bauthorization["']?[ \t]*[:=][ \t]*["']?(?:Bearer|Basic)[ \t]+)[\w.~+/=-]*[\w~+/=-]/gi
const PROVIDER_KEY = /\b(?:sk-[\w-]{12,}|AIza[\w-]{35})\b/g
const URL_CREDENTIALS = /(https?:\/\/)[^\s/?#@<>"']+@/gi

/** Tracks credentials used by this provider request for server-side error formatting. */
export function createProviderErrorRedactor(apiKey?: string) {
  const secrets = new Set<string>()
  rememberSecret(apiKey)

  function rememberSecret(secret?: string) {
    if (!secret) return
    secrets.add(secret)
    try {
      const encoded = encodeURIComponent(secret)
      secrets.add(encoded)
      secrets.add(encoded.replace(/%[\dA-F]{2}/g, (hex) => hex.toLowerCase()))
      secrets.add(encoded.replaceAll('%20', '+'))
    } catch {
      // A malformed Unicode value can still appear literally or JSON-escaped.
    }
    secrets.add(JSON.stringify(secret).slice(1, -1))
  }

  function rememberField(name: string, value: string) {
    if (!CREDENTIAL_FIELDS.test(name)) return
    const auth = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value)
    rememberSecret(auth?.[1] ?? value)
    if (name.toLowerCase() !== 'cookie') return
    for (const cookie of value.split(';')) {
      const equals = cookie.indexOf('=')
      if (equals !== -1) rememberSecret(cookie.slice(equals + 1).trim())
    }
  }

  function trackCredentials(
    headers: HeadersInit | undefined,
    parameters?: Record<string, unknown>,
  ) {
    new Headers(headers).forEach((value, name) => rememberField(name, value))
    for (const [name, value] of Object.entries(parameters ?? {})) {
      if (typeof value === 'string') rememberField(name, value)
    }
  }

  function redact(message: string) {
    const knownSecrets = [...secrets].sort((a, b) => b.length - a.length)
    return redactKnownSecrets(message, knownSecrets)
      .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
      .replace(LABELED_SECRET, (_, label: string, value: string) => {
        const quote = /^["']/.exec(value)?.[0] ?? ''
        return `${label}${quote}${REDACTED}${quote}`
      })
      .replace(AUTH_HEADER_VALUE, `$1${REDACTED}`)
      .replace(AUTH_VALUE, `$1$2${REDACTED}`)
      .replace(PROVIDER_KEY, REDACTED)
  }

  return { trackCredentials, redact }
}

function redactKnownSecrets(message: string, secrets: string[]) {
  if (!secrets.length) return message
  const patterns = secrets.map((secret) => {
    const literal = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return secret.length < 8 ? `(?<![\\w])${literal}(?![\\w])` : literal
  })
  return message.replace(new RegExp(patterns.join('|'), 'g'), REDACTED)
}
