import { Code } from '@/components/ui/code'
import { getToolStatus } from '@/lib/chat/parts'
import { parseOutputValue } from '@/lib/chat/tool-output'
import { getDescription } from '@cv/core/approval-presentation'
import type { ScriptInput } from '@cv/core/workspace/exec'

import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

export function ExecBlock(props: ToolRendererProps) {
  const input = parseOutputValue<Partial<ScriptInput>>(props.part.input)
  const status = getToolStatus(props.part)
  const inFlight = !props.forceError && (status === 'pending' || status === 'running')
  const label = getDescription(input)
    ?? (inFlight ? 'Executing tools' : 'Executed tools')

  return (
    <ToolShell {...props} label={label} shimmer={inFlight}>
      {typeof input?.code === 'string' && input.code.length > 0 && (
        <Code
          text={input.code}
          highlighting={false}
          className='min-h-0 rounded-md'
          innerClassName='bg-m3-surface-container max-h-[min(384px,50dvh)] rounded-md p-3 text-xs select-text'
          hugParent
        />
      )}
    </ToolShell>
  )
}
