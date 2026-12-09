import * as ToolNames from '@cv/core/tool-names'
import type { ToolUIPart } from 'ai'

import { ToolBlock } from '../tool-block'
import { FileChangeBlock } from './file-change-block'
import { ListSkillsBlock } from './list-skills-block'
import { PlanBlock } from './plan-block'
import { QuestionBlock } from './question-block'
import { ShellBlock } from './shell-block'
import { ShellGroupBlock } from './shell-group-block'
import { SubagentBlock } from './subagent-block'
import { EditTodoBlock, WriteTodoBlock } from './todo-block'
import { CopyAttachmentBlock, InfoToolBlock, SearchMcpToolsBlock } from './tool-summary-blocks'
import { WebFetchBlock } from './web-fetch-block'
import { YieldBlock } from './yield-block'

export type ToolRendererProps = {
  part: ToolUIPart
  messageId: string
  forceError?: boolean
}

export function ToolPartBlock(props: ToolRendererProps) {
  switch (props.part.type.slice('tool-'.length)) {
    case ToolNames.WRITE_FILE_TOOL_NAME:
    case ToolNames.EDIT_FILE_TOOL_NAME:
      return <FileChangeBlock {...props} />
    case ToolNames.SHELL_TOOL_NAME:
      return (
        <ShellGroupBlock
          parts={[props.part]}
          messageId={props.messageId}
          toolErrors={props.forceError ? [props.part.toolCallId] : undefined}
        />
      )
    case ToolNames.SHELL_OUTPUT_TOOL_NAME:
      return <ShellBlock {...props} />
    case ToolNames.WEB_FETCH_TOOL_NAME:
      return <WebFetchBlock {...props} />
    case ToolNames.LIST_SKILLS_TOOL_NAME:
      return <ListSkillsBlock {...props} />
    case ToolNames.COPY_ATTACHMENT_TOOL_NAME:
      return <CopyAttachmentBlock {...props} />
    case ToolNames.INFO_TOOL_NAME:
      return <InfoToolBlock {...props} />
    case ToolNames.SEARCH_MCP_TOOLS_NAME:
      return <SearchMcpToolsBlock {...props} />
    case ToolNames.TASK_TOOL_NAME:
      return <SubagentBlock {...props} />
    case ToolNames.WRITE_PLAN_TOOL_NAME:
    case ToolNames.EDIT_PLAN_TOOL_NAME:
    case ToolNames.ENTER_PLAN_MODE_TOOL_NAME:
    case ToolNames.EXIT_PLAN_MODE_TOOL_NAME:
      return <PlanBlock {...props} />
    case ToolNames.WRITE_TODO_TOOL_NAME:
      return <WriteTodoBlock {...props} />
    case ToolNames.EDIT_TODO_TOOL_NAME:
      return <EditTodoBlock {...props} />
    case ToolNames.ASK_TOOL_NAME:
      return <QuestionBlock {...props} />
    case ToolNames.YIELD_TOOL_NAME:
      return <YieldBlock {...props} />
    default:
      return <ToolBlock {...props} />
  }
}
