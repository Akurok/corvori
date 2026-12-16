import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'
import Ajv2020 from 'ajv/dist/2020.js'

import { parseMcpInputSchema } from './types/mcp-catalog'

const options = {
  strictSchema: true,
  strictTypes: false,
  strictTuples: false,
  strictRequired: false,
  validateSchema: true,
  allErrors: true,
}
const draft7 = addFormats(new Ajv(options))
const draft2020 = addFormats(new Ajv2020(options))

type CompiledValidator = ReturnType<AjvJsonSchemaValidator['getValidator']>

const MAX_VALIDATOR_CACHE_ENTRIES = 256
const MAX_CACHED_SCHEMA_CHARS = 256 * 1024
const validatorCache = new Map<string, CompiledValidator>()

/** Compiles self-contained MCP schemas without silently ignoring unsupported constraints. */
export function mcpInputValidator(raw: string): CompiledValidator {
  const cached = validatorCache.get(raw)
  if (cached) {
    validatorCache.delete(raw)
    validatorCache.set(raw, cached)
    return cached
  }

  const schema = parseMcpInputSchema(raw)
  const dialect = schema.$schema
  const legacy = typeof dialect === 'string' && /draft-07\//.test(dialect)
  const ajv = legacy ? draft7 : draft2020
  // Only standard meta-schemas survive between tools; repeated $ids never reuse another tool's validator.
  ajv.removeSchema()
  let validator: CompiledValidator
  try {
    validator = new AjvJsonSchemaValidator(ajv).getValidator(schema)
  } finally {
    ajv.removeSchema()
  }

  if (raw.length <= MAX_CACHED_SCHEMA_CHARS) {
    if (validatorCache.size >= MAX_VALIDATOR_CACHE_ENTRIES) {
      const oldest = validatorCache.keys().next().value
      if (oldest !== undefined) validatorCache.delete(oldest)
    }
    validatorCache.set(raw, validator)
  }
  return validator
}
