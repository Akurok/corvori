import { isIPv4 } from 'node:net'

export function privateAddress(host: string) {
  if (!isIPv4(host)) return false
  const [a, b] = host.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

export function remoteOrigin(input: string) {
  const invalid = new Error('Server address must only contain protocol and origin.')
  if (typeof input !== 'string') throw invalid
  const trimmed = input.trim()
  const hasScheme = /^[a-z][a-z\d+.-]*:(?:\/\/|(?!\d+(?:\/|$)))/i.test(trimmed)
  const candidate = trimmed && !hasScheme ? `https://${trimmed}` : trimmed
  if (!/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(candidate)) {
    throw invalid
  }
  const url = URL.parse(candidate)
  if (!url || url.username || url.password || url.pathname !== '/') throw invalid
  if (url.protocol === 'http:') {
    const raw = candidate.split('/')[2].split(':')[0]
    if (raw !== url.hostname || !privateAddress(raw)) {
      throw new Error('Use HTTPS for public addresses and hostnames.')
    }
  }
  return url.origin
}

/** Limit cleartext to the approved frontend and its same-host LAN services. */
export function allowedRequest(origin: string, request: string, main: boolean) {
  const url = new URL(request)
  if (url.username || url.password) return false
  if (main) return url.origin === origin && ['http:', 'https:'].includes(url.protocol)
  if (['https:', 'wss:', 'data:', 'blob:'].includes(url.protocol)) return true
  const source = new URL(origin)
  if (source.protocol !== 'http:' || url.hostname !== source.hostname) return false
  return ['http:', 'ws:'].includes(url.protocol)
    && [source.port, '3210', '3211'].includes(url.port)
}

export function loopback(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid local port')
  }
  return 'http://localhost:' + port
}
