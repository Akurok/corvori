import type { DiscoveryConnection } from './model-discovery'

export function compatibleBasePath(path: string) {
  return path.replace(/\/+$/, '').replace(/\/(responses|chat\/completions)$/, '')
}

/** Resolves the model list endpoint within the connection's credential scope. */
export function compatibleModelsURL(
  connection: Pick<DiscoveryConnection, 'baseURL' | 'modelDiscoveryURL'>,
): URL {
  const base = providerURL(connection.baseURL, 'Base URL')
  if (connection.modelDiscoveryURL?.trim()) {
    const override = providerURL(
      connection.modelDiscoveryURL,
      'Model Discovery URL',
    )
    if (override.origin !== base.origin) {
      throw new Error('Model Discovery URL must use the same origin as Base URL')
    }
    return override
  }

  base.pathname = `${compatibleBasePath(base.pathname)}/models`
  return base
}

function providerURL(value: string | undefined, field: string) {
  let url: URL
  try {
    url = new URL(value ?? '')
  } catch {
    throw new Error(`${field} must be an absolute HTTP or HTTPS URL`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${field} must be an absolute HTTP or HTTPS URL`)
  }
  if (url.username || url.password) {
    throw new Error(`${field} cannot contain a username or password`)
  }
  url.hash = ''
  return url
}
