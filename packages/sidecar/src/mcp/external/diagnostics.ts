import { MAX_MCP_STDERR_CHARS, type McpConnection } from '@cv/core/types'

/** Bounds stderr and redacts configured credentials, including split chunks. */
export class McpDiagnostics {
  private raw = ''
  private readonly secrets: string[]
  private readonly carry: number
  stderr = ''

  constructor(connection: McpConnection) {
    this.secrets = [
      connection.apiKey,
      ...Object.values(connection.secretEnv ?? {}),
    ].filter((value): value is string => !!value)
    this.carry = Math.max(0, ...this.secrets.map((secret) => secret.length)) * 2
  }

  redact(text: string) {
    for (const secret of this.secrets)
      text = text.replaceAll(secret, '[redacted]')
    return text
  }

  append(chunk: string) {
    this.raw = (this.raw + chunk).slice(-(MAX_MCP_STDERR_CHARS + this.carry))
    let text = this.redact(this.raw)
    // Withhold trailing credential prefixes until the next chunk arrives.
    for (const secret of this.secrets) {
      for (
        let length = Math.min(secret.length - 1, text.length);
        length > 0;
        length--
      ) {
        if (!text.endsWith(secret.slice(0, length))) continue
        text = text.slice(0, -length) + '[redacted]'
        break
      }
    }
    this.stderr = text.slice(-MAX_MCP_STDERR_CHARS)
  }
}
