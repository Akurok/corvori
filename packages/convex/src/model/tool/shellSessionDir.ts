import { analyzeShellPathCandidates } from '../../lib/tool/approval'
import type { WorkspaceToolContext } from './context'

export function shouldBindSessionDir(
  command: string,
  context: WorkspaceToolContext,
): true | undefined {
  if (!context.workspace?.sessionFiles || !command.includes('SESSION_DIR')) {
    return undefined
  }
  const { complete, sessionPaths } = analyzeShellPathCandidates(command)
  return complete && sessionPaths ? true : undefined
}
