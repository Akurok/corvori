import { getToolStatus } from '@/lib/chat/parts'

import { FileToolLabel } from './file-tool-label'
import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

export function ReadFileBlock({ part, messageId, forceError }: ToolRendererProps) {
  const path = (part.input as { path?: string } | undefined)?.path
  const action = getToolStatus(part) === 'running' ? 'Reading' : 'Read'

  return (
    <ToolShell
      data-slot='read-file-block'
      part={part}
      messageId={messageId}
      forceError={forceError}
      label={<FileToolLabel action={action} path={path} />}
    />
  )
}
