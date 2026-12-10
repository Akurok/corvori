import { Code } from '@/components/ui/code'
import { getToolStatus } from '@/lib/chat/parts'
import { parseOutputValue } from '@/lib/chat/tool-output'
import type { ScriptInput } from '@cv/core/workspace/exec'

import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

export function ExecBlock(props: ToolRendererProps) {
  const input = parseOutputValue<Pick<ScriptInput, 'code'>>(props.part.input)
  const status = getToolStatus(props.part)
  const inFlight = !props.forceError && (status === 'pending' || status === 'running')

  return (
    <ToolShell {...props} label={inFlight ? 'Executing tools' : 'Executed tools'}>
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
