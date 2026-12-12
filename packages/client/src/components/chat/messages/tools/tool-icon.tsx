import type { IconComponent } from '@/components/ui/icons'
import { BookOpenTextIcon, CircleHelpIcon, ClipboardListIcon, ClockIcon, CodeIcon, ForwardIcon, GlobeIcon, LibraryIcon, ListIcon, ListTodoIcon, NetworkIcon, PaperclipIcon, PencilIcon, PlugIcon, SquareTerminalIcon } from '@/components/ui/icons'
import type { BuiltinToolName } from '@cv/core/tool-capabilities'
import * as ToolNames from '@cv/core/tool-names'

type ToolIconName =
  | BuiltinToolName
  | typeof ToolNames.EXEC_TOOL_NAME
  | typeof ToolNames.LIST_TOOL_NAME
  | typeof ToolNames.ENTER_PLAN_MODE_TOOL_NAME
  | typeof ToolNames.EXIT_PLAN_MODE_TOOL_NAME

const TOOL_ICONS: Record<ToolIconName, IconComponent> = {
  [ToolNames.SEARCH_DOCUMENTS_TOOL_NAME]: BookOpenTextIcon,
  [ToolNames.SEARCH_MEMORIES_TOOL_NAME]: LibraryIcon,
  [ToolNames.UPDATE_MEMORY_TOOL_NAME]: PencilIcon,
  [ToolNames.WRITE_FILE_TOOL_NAME]: PencilIcon,
  [ToolNames.EDIT_FILE_TOOL_NAME]: PencilIcon,
  [ToolNames.READ_FILE_TOOL_NAME]: BookOpenTextIcon,
  [ToolNames.READ_ATTACHMENT_TOOL_NAME]: PaperclipIcon,
  [ToolNames.COPY_ATTACHMENT_TOOL_NAME]: PaperclipIcon,
  [ToolNames.ATTACH_FILE_TOOL_NAME]: PaperclipIcon,
  [ToolNames.WEB_SEARCH_TOOL_NAME]: GlobeIcon,
  [ToolNames.WEB_FETCH_TOOL_NAME]: GlobeIcon,
  [ToolNames.SHELL_TOOL_NAME]: SquareTerminalIcon,
  [ToolNames.SHELL_OUTPUT_TOOL_NAME]: SquareTerminalIcon,
  [ToolNames.KILL_SHELL_TOOL_NAME]: SquareTerminalIcon,
  [ToolNames.TASK_TOOL_NAME]: NetworkIcon,
  [ToolNames.WRITE_PLAN_TOOL_NAME]: ClipboardListIcon,
  [ToolNames.EDIT_PLAN_TOOL_NAME]: ClipboardListIcon,
  [ToolNames.ENTER_PLAN_MODE_TOOL_NAME]: ClipboardListIcon,
  [ToolNames.EXIT_PLAN_MODE_TOOL_NAME]: ClipboardListIcon,
  [ToolNames.WRITE_TODO_TOOL_NAME]: ListTodoIcon,
  [ToolNames.EDIT_TODO_TOOL_NAME]: ListTodoIcon,
  [ToolNames.ASK_TOOL_NAME]: CircleHelpIcon,
  [ToolNames.SLEEP_TOOL_NAME]: ClockIcon,
  [ToolNames.YIELD_TOOL_NAME]: ForwardIcon,
  [ToolNames.LIST_SKILLS_TOOL_NAME]: LibraryIcon,
  [ToolNames.READ_SKILL_TOOL_NAME]: BookOpenTextIcon,
  [ToolNames.SEARCH_MCP_TOOLS_NAME]: PlugIcon,
  [ToolNames.CALL_MCP_TOOL_NAME]: PlugIcon,
  [ToolNames.MCP_PROTOCOL_TOOL_NAME]: PlugIcon,
  [ToolNames.READ_MCP_OUTPUT_TOOL_NAME]: PlugIcon,
  [ToolNames.EXEC_TOOL_NAME]: CodeIcon,
  [ToolNames.LIST_TOOL_NAME]: ListIcon,
}

/** Renders a consistent decorative icon for a built-in tool. */
export function ToolIcon({ name }: { name: string }) {
  const icons: Partial<Record<string, IconComponent>> = TOOL_ICONS
  const Icon = Object.hasOwn(icons, name) ? icons[name] : undefined
  if (!Icon) return null

  return (
    <Icon
      aria-hidden="true"
      className="text-muted-foreground size-3.5 shrink-0"
    />
  )
}
