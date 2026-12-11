import { isScopedPath, unescapeScopedPath } from '../workspace/scoped-path'

/** Visit JSON values without treating property names as arguments. */
export function mapMcpStrings(
  value: unknown,
  map: (text: string) => string,
): unknown {
  if (typeof value === 'string') {
    return map(value)
  }
  if (Array.isArray(value)) {
    return value.map((child) => mapMcpStrings(child, map))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key,
      mapMcpStrings(child, map),
    ]))
  }
  return value
}

export function mcpPathAliases(value: unknown) {
  const paths = new Set<string>()
  let hasEscapes = false
  mapMcpStrings(value, (text) => {
    if (isScopedPath(text)) paths.add(text)
    if (unescapeScopedPath(text) !== undefined) hasEscapes = true
    return text
  })
  return { paths: [...paths], hasEscapes }
}

const schemaMaps = [
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
]
const schemaChildren = [
  'items',
  'additionalItems',
  'additionalProperties',
]
const shapeKeys = [
  'type',
  '$ref',
  '$id',
  '$schema',
  '$anchor',
  'title',
  'description',
  'required',
  'minItems',
  'maxItems',
  'minProperties',
  'maxProperties',
]

/** Preserve argument structure while native validation checks resolved values. */
export function mcpArgumentShape(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(mcpArgumentShape)
  if (typeof schema === 'boolean' || !schema || typeof schema !== 'object') {
    return schema
  }

  const raw = schema as Record<string, unknown>
  const result = Object.fromEntries(
    shapeKeys.flatMap((key) =>
      Object.hasOwn(raw, key) ? [[key, raw[key]]] : []
    ),
  )

  for (const key of schemaMaps) {
    const children = raw[key]
    if (children && typeof children === 'object') {
      result[key] = Object.fromEntries(
        Object.entries(children).map((
          [name, child],
        ) => [name, mcpArgumentShape(child)]),
      )
    }
  }
  for (const key of [...schemaChildren, 'prefixItems', 'allOf']) {
    if (Object.hasOwn(raw, key)) result[key] = mcpArgumentShape(raw[key])
  }

  const alternatives = raw.anyOf ?? raw.oneOf
  if (alternatives) result.anyOf = mcpArgumentShape(alternatives)

  return result
}
