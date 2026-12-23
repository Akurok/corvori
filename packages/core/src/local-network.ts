export function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  )
}

export function isLocalNetworkHostname(hostname: string): boolean {
  if (isLoopbackHostname(hostname) || hostname.endsWith('.local')) return true

  const octets = hostname.split('.').map(Number)
  if (octets.length !== 4 || octets.some(octet => Number.isNaN(octet))) return false

  const [a, b] = octets
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}
