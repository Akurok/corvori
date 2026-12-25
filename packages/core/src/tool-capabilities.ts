import * as ToolNames from './tool-names'

/** One opt-in setting for each coherent built-in workflow. */
export const TOOL_CAPABILITIES = [
  {
    name: ToolNames.ASK_TOOL_NAME,
    label: 'Ask questions',
    description: 'Ask you for decisions when needed.',
    category: 'general',
    tools: [ToolNames.ASK_TOOL_NAME],
  },
  {
    name: ToolNames.VISUALIZE_TOOL_NAME,
    label: 'Visualize',
    description: 'Show interactive graphical elements in chat.',
    category: 'general',
    tools: [ToolNames.VISUALIZE_TOOL_NAME],
  },
  {
    name: ToolNames.SLEEP_TOOL_NAME,
    label: 'Wait',
    description: 'Pause for a short time and resume the same turn.',
    category: 'general',
    tools: [ToolNames.SLEEP_TOOL_NAME],
  },
  {
    name: ToolNames.READ_ATTACHMENT_TOOL_NAME,
    label: 'Read attachments',
    description: 'Read attached files.',
    category: 'general',
    tools: [ToolNames.READ_ATTACHMENT_TOOL_NAME],
  },
  {
    name: 'process_attachments',
    label: 'Process attachments',
    description: 'Copy and present attachments.',
    category: 'general',
    tools: [ToolNames.COPY_ATTACHMENT_TOOL_NAME, ToolNames.ATTACH_FILE_TOOL_NAME],
  },
  {
    name: ToolNames.SEARCH_MEMORIES_TOOL_NAME,
    label: 'Search memories',
    description: 'Look up memories from past interactions.',
    category: 'memory',
    tools: [ToolNames.SEARCH_MEMORIES_TOOL_NAME],
  },
  {
    name: ToolNames.UPDATE_MEMORY_TOOL_NAME,
    label: 'Update memory',
    description: 'Save, correct, or forget a memory.',
    category: 'memory',
    tools: [ToolNames.UPDATE_MEMORY_TOOL_NAME],
  },
  {
    name: ToolNames.SEARCH_DOCUMENTS_TOOL_NAME,
    label: 'Search documents',
    description:
      'Find accessible pages by title. Enable Delegate tasks to edit them through a document assistant.',
    category: 'collaboration',
    tools: [ToolNames.SEARCH_DOCUMENTS_TOOL_NAME],
  },
  {
    name: ToolNames.TASK_TOOL_NAME,
    label: 'Delegate tasks',
    description: 'Launch and message subagents.',
    category: 'collaboration',
    tools: [ToolNames.TASK_TOOL_NAME, ToolNames.SEND_MESSAGE_TOOL_NAME],
  },
  {
    name: ToolNames.YIELD_TOOL_NAME,
    label: 'Hand off turns',
    description: 'Let another agent respond next.',
    category: 'collaboration',
    tools: [ToolNames.YIELD_TOOL_NAME],
  },
  {
    name: ToolNames.WEB_FETCH_TOOL_NAME,
    label: 'Web fetch',
    description: 'Fetch a web page as readable text.',
    category: 'web',
    tools: [ToolNames.WEB_FETCH_TOOL_NAME],
  },
  {
    name: ToolNames.WEB_SEARCH_TOOL_NAME,
    label: 'Web search',
    description: 'Search through your configured search engines.',
    category: 'web',
    tools: [ToolNames.WEB_SEARCH_TOOL_NAME],
  },
  {
    name: ToolNames.READ_FILE_TOOL_NAME,
    label: 'Read files',
    description: 'Read files in source directories and agent folders.',
    category: 'workspace',
    tools: [ToolNames.READ_FILE_TOOL_NAME],
    requiresAdmin: true,
  },
  {
    name: 'edit_files',
    label: 'Edit files',
    description: 'Create, replace, and edit files.',
    category: 'workspace',
    tools: [ToolNames.WRITE_FILE_TOOL_NAME, ToolNames.EDIT_FILE_TOOL_NAME],
    requiresAdmin: true,
  },
  {
    name: ToolNames.SHELL_TOOL_NAME,
    label: 'Shell',
    description: 'Run shell commands on the host machine.',
    category: 'workspace',
    tools: [
      ToolNames.SHELL_TOOL_NAME,
      ToolNames.SHELL_OUTPUT_TOOL_NAME,
      ToolNames.KILL_SHELL_TOOL_NAME,
    ],
    requiresAdmin: true,
  },
  {
    name: 'plan',
    label: 'Planning',
    description: 'Write and edit plans while plan mode is active.',
    category: 'planning',
    tools: [
      ToolNames.WRITE_PLAN_TOOL_NAME,
      ToolNames.EDIT_PLAN_TOOL_NAME,
    ],
    requiresAdmin: true,
  },
  {
    name: 'todo',
    label: 'Todo list',
    description: 'Create and update a task list.',
    category: 'planning',
    tools: [ToolNames.WRITE_TODO_TOOL_NAME, ToolNames.EDIT_TODO_TOOL_NAME],
  },
  {
    name: 'mcp_access',
    label: 'MCP access',
    description: 'Discover and call MCP servers.',
    category: 'mcp-skills',
    tools: [
      ToolNames.SEARCH_MCP_TOOLS_NAME,
      ToolNames.CALL_MCP_TOOL_NAME,
      ToolNames.MCP_PROTOCOL_TOOL_NAME,
      ToolNames.READ_MCP_OUTPUT_TOOL_NAME,
    ],
  },
  {
    name: 'skills',
    label: 'Skills',
    description: 'Make use of available skills.',
    category: 'mcp-skills',
    tools: [ToolNames.LIST_SKILLS_TOOL_NAME, ToolNames.READ_SKILL_TOOL_NAME],
    requiresAdmin: true,
  },
] as const

export type ToolCapability = (typeof TOOL_CAPABILITIES)[number]
export type BuiltinToolName = ToolCapability['tools'][number]

export const BUILTIN_TOOL_NAMES: readonly string[] = TOOL_CAPABILITIES.flatMap(
  (capability) => [...capability.tools],
)

const capabilityNames = new Set<string>(
  TOOL_CAPABILITIES.map((row) => row.name),
)
export function isToolInfrastructureName(name: string) {
  return (ToolNames.EXEC_TOOLS as readonly string[]).includes(name)
    || name === ToolNames.DISPATCH_ERROR_TOOL
}

const reserved = new Set<string>([
  ...ToolNames.EXEC_TOOLS,
  ...BUILTIN_TOOL_NAMES,
  ...capabilityNames,
  ToolNames.DISPATCH_ERROR_TOOL,
])

/** Protects both callable names and selection keys from external aliases. */
export function isReservedToolName(name: string) {
  return reserved.has(name)
}

/** Expands saved capability choices without granting missing prerequisites. */
export function selectedBuiltinTools(
  selection: readonly string[] = [],
): string[] {
  const selected = new Set(selection)
  return TOOL_CAPABILITIES.filter((row) => selected.has(row.name)).flatMap(
    (row) => [...row.tools],
  )
}

export const FILESYSTEM_TOOL_NAMES = [
  ToolNames.READ_FILE_TOOL_NAME,
  ToolNames.WRITE_FILE_TOOL_NAME,
  ToolNames.EDIT_FILE_TOOL_NAME,
  ToolNames.SHELL_TOOL_NAME,
  ToolNames.SHELL_OUTPUT_TOOL_NAME,
  ToolNames.KILL_SHELL_TOOL_NAME,
] as const

export function hasFilesystemTools(names: readonly string[]) {
  return FILESYSTEM_TOOL_NAMES.some((name) => names.includes(name))
}

/** Drops retired member selections while preserving independent external choices. */
export function normalizeToolSelection(names: readonly string[] = []) {
  return [...new Set(names)].filter(
    (name) => !isReservedToolName(name) || capabilityNames.has(name),
  )
}

/** Changes only the requested choices, retaining external selections absent from discovery. */
export function toggleToolSelection(
  selection: readonly string[],
  targets: readonly string[],
  available: readonly { name: string }[],
) {
  const selected = new Set(normalizeToolSelection(selection))
  const allOn = targets.every((name) => selected.has(name))
  for (const name of targets) {
    if (allOn) selected.delete(name)
    else selected.add(name)
  }
  const ordered = available
    .filter((row) => selected.has(row.name))
    .map((row) => row.name)
  const known = new Set(ordered)
  return [...ordered, ...[...selected].filter((name) => !known.has(name))]
}

export const SESSION_FILE_TOOL_NAMES = [
  ToolNames.COPY_ATTACHMENT_TOOL_NAME,
  ToolNames.ATTACH_FILE_TOOL_NAME,
  ToolNames.READ_FILE_TOOL_NAME,
  ToolNames.WRITE_FILE_TOOL_NAME,
  ToolNames.EDIT_FILE_TOOL_NAME,
  ToolNames.SHELL_TOOL_NAME,
] as const

export function hasSessionFileTools(names: readonly string[]) {
  return SESSION_FILE_TOOL_NAMES.some((name) => names.includes(name))
}
