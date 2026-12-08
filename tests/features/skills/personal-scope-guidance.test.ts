import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { createEditFileTool, createReadFileTool, createWriteFileTool } from '@cv/convex/model/tool/files'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { withAgentHome } from '@cv/core/workspace/personal'
import { expect, test } from 'bun:test'
import { z } from 'zod'

const project = { workspaceId: 'project', path: '/project', label: 'Project' }
const home = {
  ownerId: 'owner',
  agentId: 'agent',
  path: '/homes/agent',
  revision: 0,
}

test('file and shell contracts leave scoped path guidance to the workspace note', async () => {
  // Rebuild in both directions, including a session with only a personal home.
  for (const workspace of [
    project,
    withAgentHome(project, home),
    withAgentHome(undefined, home),
    project,
    undefined,
  ]) {
    const context = { workspace, shell: '/bin/fish' } as WorkspaceToolContext
    const tools = await Promise.all([
      createReadFileTool(context),
      createWriteFileTool(context),
      createEditFileTool(context),
      createShellTool(context),
    ])
    for (const tool of tools) {
      const schema = z.toJSONSchema(tool.inputSchema as z.ZodObject)
      expect(schema.properties?.scope).toBeUndefined()
      expect(typeof tool.description).toBe('string')
      expect(JSON.stringify({ description: tool.description, schema }))
        .not.toMatch(/(?:agent|session|workspace):\/\//)
      expect(
        (tool.inputSchema as z.ZodObject).safeParse({
          path: 'file',
          command: 'pwd',
          scope: 'agent',
        }).success,
      ).toBe(false)
    }
    expect(tools[3].description).toContain('with fish')
  }
})
