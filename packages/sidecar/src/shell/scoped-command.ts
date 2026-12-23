import { shellBasename } from '@cv/core/shell/name'
import { scopedShellOperands } from '@cv/core/shell/scoped-operands'
import type { FolderWorkspace } from '@cv/core/types/workspace'

import { resolveAlias } from '../mcp/workspace/resolve-aliases'
import { shellWord } from './launch'
import { shellPath } from './system-shell'

type Input = {
  command: string
  shell?: string
  sessionId: string
  workspaceId: string
  workspace: FolderWorkspace
  allowedPaths?: string[]
  scopedPaths?: { alias: string; target: string }[]
}

/** Render scoped operands using the selected shell dialect. */
export async function resolveShellCommand(input: Input, sensitiveAliases?: Set<string>) {
  const shell = shellPath(input.shell)
  const operands = scopedShellOperands(input.command, shell)
  if (!operands.length) return input.command
  // dprint-ignore
  const powershell = /^(?:pwsh|powershell)(?:\.exe)?$/i.test(shellBasename(shell))
  const expected = input.scopedPaths
    && new Map(input.scopedPaths.map(({ alias, target }) => [alias, target]))
  let command = input.command

  for (const operand of operands.reverse()) {
    const { target } = await resolveAlias(input, operand.path)
    if (expected && expected.get(operand.path) !== target.absolutePath) {
      throw new Error('Shell path changed before launch')
    }
    const path = target.absolutePath
    if (target.sensitive) sensitiveAliases?.add(path)
    const quoted = powershell
      ? `'${path.replaceAll("'", "''")}'`
      : shellWord(path)
    command = command.slice(0, operand.start) + quoted
      + command.slice(operand.end)
  }

  return command
}
