export const VISUALIZE_TOOL_NAME = 'visualize'
export const ASK_TOOL_NAME = 'ask'
export const SLEEP_TOOL_NAME = 'sleep'
export const YIELD_TOOL_NAME = 'yield'
export const SEARCH_DOCUMENTS_TOOL_NAME = 'search_documents'
export const DOCUMENT_TOOLS = [
  'get_document_outline',
  'read_document',
  'create_document',
  'edit_document',
  'add_document_asset',
] as const
export const TASK_TOOL_NAME = 'task'
export const SEND_MESSAGE_TOOL_NAME = 'send_message'

export const READ_ATTACHMENT_TOOL_NAME = 'read_attachment'
export const COPY_ATTACHMENT_TOOL_NAME = 'copy_attachment'
export const ATTACH_FILE_TOOL_NAME = 'attach_file'
export const READ_FILE_TOOL_NAME = 'read_file'
export const WRITE_FILE_TOOL_NAME = 'write_file'
export const EDIT_FILE_TOOL_NAME = 'edit_file'
export const SHELL_TOOL_NAME = 'shell'
export const SHELL_OUTPUT_TOOL_NAME = 'shell_output'
export const KILL_SHELL_TOOL_NAME = 'kill_shell'

export const WRITE_PLAN_TOOL_NAME = 'write_plan'
export const EDIT_PLAN_TOOL_NAME = 'edit_plan'
export const WRITE_TODO_TOOL_NAME = 'write_todo'
export const EDIT_TODO_TOOL_NAME = 'edit_todo'

export const SEARCH_MEMORIES_TOOL_NAME = 'search_memories'
export const UPDATE_MEMORY_TOOL_NAME = 'update_memory'

export const WEB_FETCH_TOOL_NAME = 'web_fetch'
export const WEB_SEARCH_TOOL_NAME = 'web_search'
export const LIST_SKILLS_TOOL_NAME = 'list_skills'
export const READ_SKILL_TOOL_NAME = 'read_skill'
export const SEARCH_MCP_TOOLS_NAME = 'search_mcp_tools'
export const CALL_MCP_TOOL_NAME = 'call_mcp_tool'
export const MCP_PROTOCOL_TOOL_NAME = 'mcp_protocol'
export const READ_MCP_OUTPUT_TOOL_NAME = 'read_mcp_output'

export const EXEC_TOOL_NAME = 'exec'
export const LIST_TOOL_NAME = 'list'
export const INFO_TOOL_NAME = 'info' // dprint-ignore
export const EXEC_TOOLS = [ EXEC_TOOL_NAME, LIST_TOOL_NAME, INFO_TOOL_NAME ] as const
export const DISPATCH_ERROR_TOOL = '__cv_tool_error'

export const VISUALIZE_TOOL_PART_TYPE = `tool-${VISUALIZE_TOOL_NAME}` as const
export const SEARCH_MEMORIES_TOOL_PART_TYPE = `tool-${SEARCH_MEMORIES_TOOL_NAME}` as const
export const UPDATE_MEMORY_TOOL_PART_TYPE = `tool-${UPDATE_MEMORY_TOOL_NAME}` as const
export const ASK_TOOL_PART_TYPE = `tool-${ASK_TOOL_NAME}` as const
export const SLEEP_TOOL_PART_TYPE = `tool-${SLEEP_TOOL_NAME}` as const
export const YIELD_TOOL_PART_TYPE = `tool-${YIELD_TOOL_NAME}` as const
export const SEND_MESSAGE_TOOL_PART_TYPE = `tool-${SEND_MESSAGE_TOOL_NAME}` as const
export const TASK_TOOL_PART_TYPE = `tool-${TASK_TOOL_NAME}` as const
export const SHELL_TOOL_PART_TYPE = `tool-${SHELL_TOOL_NAME}` as const // dprint-ignore
export const SHELL_OUTPUT_TOOL_PART_TYPE = `tool-${SHELL_OUTPUT_TOOL_NAME}` as const // dprint-ignore
export const READ_ATTACHMENT_TOOL_PART_TYPE = `tool-${READ_ATTACHMENT_TOOL_NAME}` as const
export const READ_FILE_TOOL_PART_TYPE = `tool-${READ_FILE_TOOL_NAME}` as const
export const WRITE_FILE_TOOL_PART_TYPE = `tool-${WRITE_FILE_TOOL_NAME}` as const
export const EDIT_FILE_TOOL_PART_TYPE = `tool-${EDIT_FILE_TOOL_NAME}` as const // dprint-ignore
export const LIST_SKILLS_TOOL_PART_TYPE = `tool-${LIST_SKILLS_TOOL_NAME}` as const
export const EXEC_TOOL_PART_TYPE = `tool-${EXEC_TOOL_NAME}` as const
export const WRITE_PLAN_PART_TYPE = `tool-${WRITE_PLAN_TOOL_NAME}` as const
export const EDIT_PLAN_PART_TYPE = `tool-${EDIT_PLAN_TOOL_NAME}` as const

export function isMemoryTool(name: string) {
  return name === SEARCH_MEMORIES_TOOL_NAME || name === UPDATE_MEMORY_TOOL_NAME
}

export function isPlanDraftTool(name: string) {
  return name === WRITE_PLAN_TOOL_NAME || name === EDIT_PLAN_TOOL_NAME
}
