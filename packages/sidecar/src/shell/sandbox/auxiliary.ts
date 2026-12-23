import type { StartShellJobInput } from '../job-protocol'
import { directSensitivePaths } from './direct-access'
import { preparePreview } from './preview'
import { sandboxAvailability } from './readiness'

/** Apply the job policy before either auxiliary shell transport starts a child. */
export async function prepareAuxiliaryShell(
  input: StartShellJobInput,
  roots: string[],
  directArgv?: string[],
) {
  const availability = await sandboxAvailability()
  if (availability.status === 'unsupported' && !input.readOnlyWorkspace) return
  if (availability.status !== 'available') {
    throw new Error('The workspace filesystem sandbox is unavailable')
  }
  const sensitivePaths = await directSensitivePaths(input.command, input.cwd,
    input.environment)
  if (sensitivePaths.length) {
    throw new Error(
      'Direct access to a sensitive file requires a reviewed shell tool call',
    )
  }
  return preparePreview(input, roots, { argv: directArgv })
}
