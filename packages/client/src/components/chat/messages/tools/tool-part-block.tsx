import * as ToolNames from '@cv/core/tool-names'
import type { ToolUIPart } from 'ai'

import { ToolBlock } from '../tool-block'
import { ExecBlock } from './exec-block'
import { FileChangeBlock } from './file-change-block'
import { ListSkillsBlock } from './list-skills-block'
import { SearchMemoriesBlock, UpdateMemoryBlock } from './memory-block'
import { PlanToolBlock } from './plan-tool-block'
import { QuestionBlock } from './question-block'
import { ReadAttachmentBlock } from './read-attachment-block'
import { ReadFileBlock } from './read-file-block'
import { ShellBlock } from './shell-block'
import { SubagentBlock } from './subagent-block'
import { EditTodoBlock, WriteTodoBlock } from './todo-block'
import { ToolShell } from './tool-shell'
import {
  AttachFileBlock,
  CopyAttachmentBlock,
  InfoToolBlock,
  KillShellBlock,
  ReadSkillBlock,
  SearchMcpToolsBlock,
  SendMessageBlock,
  SleepBlock,
} from './tool-summary-blocks'
import { VisualizeBlock } from './visualize-block'
import { WebFetchBlock } from './web-fetch-block'
import { WebSearchBlock } from './web-search-block'
import { YieldBlock } from './yield-block'

export type ToolRendererProps = {
  part: ToolUIPart
  messageId: string
  forceError?: boolean
  alwaysExpand?: boolean
}

export function ToolPartBlock(props: ToolRendererProps) {
  switch (props.part.type.slice('tool-'.length)) {
    case ToolNames.READ_FILE_TOOL_NAME:
      return <ReadFileBlock {...props} />
    case ToolNames.READ_ATTACHMENT_TOOL_NAME:
      return <ReadAttachmentBlock {...props} />
    case ToolNames.ATTACH_FILE_TOOL_NAME:
      return <AttachFileBlock {...props} />
    case ToolNames.WRITE_FILE_TOOL_NAME:
    case ToolNames.EDIT_FILE_TOOL_NAME:
      return <FileChangeBlock {...props} />
    case ToolNames.SHELL_TOOL_NAME:
    case ToolNames.SHELL_OUTPUT_TOOL_NAME:
      return <ShellBlock {...props} />
    case ToolNames.KILL_SHELL_TOOL_NAME:
      return <KillShellBlock {...props} />
    case ToolNames.BROWSER_TOOL_NAME: {
      const input = props.part.input as { action?: string; url?: string } | undefined
      return (
        <ToolShell
          {...props}
          label={['Browser', input?.action, input?.url].filter(Boolean).join(' · ')}
        />
      )
    }
    case ToolNames.VISUALIZE_TOOL_NAME:
      return <VisualizeBlock {...props} />
    case ToolNames.WEB_FETCH_TOOL_NAME:
      return <WebFetchBlock {...props} />
    case ToolNames.WEB_SEARCH_TOOL_NAME:
      return <WebSearchBlock {...props} />
    case ToolNames.SEARCH_MEMORIES_TOOL_NAME:
      return <SearchMemoriesBlock {...props} />
    case ToolNames.UPDATE_MEMORY_TOOL_NAME:
      return <UpdateMemoryBlock {...props} />
    case ToolNames.LIST_SKILLS_TOOL_NAME:
      return <ListSkillsBlock {...props} />
    case ToolNames.READ_SKILL_TOOL_NAME:
      return <ReadSkillBlock {...props} />
    case ToolNames.COPY_ATTACHMENT_TOOL_NAME:
      return <CopyAttachmentBlock {...props} />
    case ToolNames.INFO_TOOL_NAME:
      return <InfoToolBlock {...props} />
    case ToolNames.LIST_TOOL_NAME:
      return <ToolBlock {...props} label='Listed tools' />
    case ToolNames.EXEC_TOOL_NAME:
      return <ExecBlock {...props} />
    case ToolNames.SEARCH_MCP_TOOLS_NAME:
      return <SearchMcpToolsBlock {...props} />
    case ToolNames.SEND_MESSAGE_TOOL_NAME:
      return <SendMessageBlock {...props} />
    case ToolNames.TASK_TOOL_NAME:
      return <SubagentBlock {...props} />
    case ToolNames.WRITE_PLAN_TOOL_NAME:
    case ToolNames.EDIT_PLAN_TOOL_NAME:
      return <PlanToolBlock {...props} />
    case ToolNames.WRITE_TODO_TOOL_NAME:
      return <WriteTodoBlock {...props} />
    case ToolNames.EDIT_TODO_TOOL_NAME:
      return <EditTodoBlock {...props} />
    case ToolNames.ASK_TOOL_NAME:
      return <QuestionBlock {...props} />
    case ToolNames.SLEEP_TOOL_NAME:
      return <SleepBlock {...props} />
    case ToolNames.YIELD_TOOL_NAME:
      return <YieldBlock {...props} />
    default:
      return <ToolBlock {...props} />
  }
}
