import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

export function PlanToolBlock({ part, messageId, forceError }: ToolRendererProps) {
  return (
    <ToolShell
      part={part}
      messageId={messageId}
      forceError={forceError}
      label={<span className='font-medium'>Planning</span>}
    />
  )
}
