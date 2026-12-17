import { MAX_MCP_STDERR_CHARS, type McpConnection } from '@cv/core/types'

/** Checks whether text ends with the first `length` characters of secret without slicing. */
function endsWithPrefix(
  text: string,
  secret: string,
  length: number,
): boolean {
  const offset = text.length - length
  for (let i = 0; i < length; i++) {
    if (text.charCodeAt(offset + i) !== secret.charCodeAt(i)) return false
  }
  return true
}

/** Bounds stderr and redacts configured credentials, including split chunks. */
export class McpDiagnostics {
  private committed = ''
  private tail = ''
  private readonly secrets: string[]
  private readonly keep: number
  private readonly carry: number
  stderr = ''

  constructor(connection: McpConnection) {
    this.secrets = [
      connection.apiKey,
      ...Object.values(connection.secretEnv ?? {}),
    ].filter((value): value is string => !!value)
    const maxSecret = Math.max(0, ...this.secrets.map((secret) => secret.length))
    this.keep = Math.max(0, maxSecret - 1)
    this.carry = maxSecret * 2
  }

  redact(text: string) {
    if (!this.secrets.length) return text
    for (const secret of this.secrets) {
      text = text.replaceAll(secret, '[redacted]')
    }
    return text
  }

  append(chunk: string) {
    if (!chunk) return
    if (!this.secrets.length) {
      this.stderr = (this.stderr + chunk).slice(-MAX_MCP_STDERR_CHARS)
      return
    }

    let raw = this.tail + chunk
    const maxRaw = MAX_MCP_STDERR_CHARS + this.carry
    if (raw.length > maxRaw) {
      raw = raw.slice(-maxRaw)
      this.committed = ''
    }

    const boundary = raw.length - this.keep
    if (boundary > 0 && !this.hasSecretNearTail(raw, boundary)) {
      this.committed = (
        this.committed + this.redact(raw.slice(0, boundary))
      ).slice(-MAX_MCP_STDERR_CHARS)
      this.tail = raw.slice(boundary)
      this.stderr = (
        this.committed + this.withholdTrailingPrefix(this.tail)
      ).slice(-MAX_MCP_STDERR_CHARS)
      return
    }

    this.tail = raw
    const display = this.withholdTrailingPrefix(this.redact(this.tail))
    this.stderr = (this.committed + display).slice(-MAX_MCP_STDERR_CHARS)
  }

  /** Reports whether any secret matches across or after the commit boundary. */
  private hasSecretNearTail(raw: string, boundary: number): boolean {
    const start = Math.max(0, boundary - this.keep)
    for (const secret of this.secrets) {
      if (raw.indexOf(secret, start) !== -1) return true
    }
    return false
  }

  /** Withholds trailing credential prefixes until the next chunk arrives. */
  private withholdTrailingPrefix(text: string): string {
    for (const secret of this.secrets) {
      const startMin = Math.max(0, text.length - (secret.length - 1))
      const first = secret.charCodeAt(0)
      for (let pos = startMin; pos < text.length; pos++) {
        if (text.charCodeAt(pos) !== first) continue
        if (endsWithPrefix(text, secret, text.length - pos)) {
          text = text.slice(0, pos) + '[redacted]'
          break
        }
      }
    }
    return text
  }
}
