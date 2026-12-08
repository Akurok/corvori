export type FileScope = 'workspace' | 'agent' | 'session'

export type ScopedPath = {
  scope: FileScope
  path: string
  explicit: boolean
}

const prefix = /^(agent|workspace|session):\/\//

export function isScopedPath(value: string) {
  return prefix.test(value)
}

/** Decodes the escape used when an argument needs a literal scoped URI. */
export function unescapeScopedPath(value: string) {
  const escaped = /^(agent|workspace|session):\\\/\//.exec(value)
  return escaped
    ? `${escaped[1]}://${value.slice(escaped[0].length)}`
    : undefined
}

/** Parses filesystem prefixes without URL decoding or host-dependent path rules. */
export function parseScopedPath(value: string): ScopedPath {
  const match = prefix.exec(value)
  if (!match) {
    if (/^(?:agent|workspace|session):|^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
      throw new Error(
        'Invalid filesystem prefix; use agent://, workspace://, or session://',
      )
    }
    return { scope: 'workspace', path: value, explicit: false }
  }

  const filePath = value.slice(match[0].length)
  if (/^(?:[\\/]|[a-z]:)/i.test(filePath) || filePath.includes('\0')) {
    throw new Error('Scoped paths must be relative to their root')
  }
  let depth = 0
  for (const part of filePath.split(/[\\/]/)) {
    if (!part || part === '.') continue
    depth += part === '..' ? -1 : 1
    if (depth < 0) throw new Error('Path escapes the selected filesystem root')
  }
  return { scope: match[1] as FileScope, path: filePath || '.', explicit: true }
}

/** Preserves the chosen filesystem prefix in model-facing paths. */
export function scopedDisplayPath(input: string, relativePath: string): string {
  const parsed = parseScopedPath(input)
  if (!parsed.explicit) return relativePath
  return `${parsed.scope}://${relativePath === '.' ? '' : relativePath}`
}

/** Displays absolute paths under the managed session root using its alias. */
export function aliasSessionPath(value: string, root?: string): string {
  if (!root) return value

  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(root)
  const target = windows ? value.replaceAll('\\', '/') : value
  const base = (windows ? root.replaceAll('\\', '/') : root).replace(/\/+$/, '')
  const comparable = windows ? target.toLowerCase() : target
  const prefix = windows ? base.toLowerCase() : base
  if (comparable === prefix) return 'session://'
  if (!comparable.startsWith(`${prefix}/`)) return value

  const relative = target.slice(base.length + 1).replace(/^\/+/, '')
  return `session://${relative}`
}
