import type { DiscoveryConnection } from './model-discovery'
import { sha256 } from './sha256'

/** Binds a discovery preview to its connection configuration without storing secrets. */
export async function discoveryFingerprint(connection: DiscoveryConnection) {
  const fields = [
    connection.id,
    connection.auth ?? 'apiKey',
    connection.baseURL || '',
    connection.extraHeaders || '',
    connection.apiKey || '',
  ]
  const override = connection.modelDiscoveryURL?.trim()
  if (override) fields.push(override)
  return sha256(JSON.stringify(fields))
}
