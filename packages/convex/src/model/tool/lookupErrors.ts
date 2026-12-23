import { BUILTIN_TOOL_NAMES } from '@cv/core/tool-capabilities'

import { findToolName, type ToolManifest } from './manifest'

export const TOOL_ACCESS_DENIED = 'You cannot use this tool.' // dprint-ignore
export const TOOL_RUNTIME_UNAVAILABLE = 'Tool unavailable, try again later.'
export const TOOL_UNAVAILABLE = 'This tool is unavailable.'
export const TOOL_INVALID = "This tool doesn't exist."

/** Classifies a missing alias using built-ins and tools already shown to the model. */
export function missingToolMessage(alias: string, advertised: ToolManifest) {
  const known = BUILTIN_TOOL_NAMES.includes(alias)
    || findToolName(advertised, alias) !== undefined
  return known ? TOOL_ACCESS_DENIED : TOOL_INVALID
}
