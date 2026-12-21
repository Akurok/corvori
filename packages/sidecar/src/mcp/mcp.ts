import * as ToolNames from '@cv/core/tool-names'
import { TOOL_DESCRIPTIONS, webFetchQuerySchema, webSearchSchema } from '@cv/core/types'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { Context } from 'hono'
import { z } from 'zod'

import { fetchWeb } from './fetch/web_fetch'
import { editFileFields, readFileFields, shellFields, writeFileFields } from './tool-fields'
import { searchWeb } from './web_search'
import { editWorkspaceFile, readWorkspaceFile, runWorkspaceCommand, writeWorkspaceFile } from './workspace/workspace'

export async function handleMcpRequest(c: Context): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  const server = buildMcpServer(c.req.raw.signal)

  try {
    await server.connect(transport)
    return await transport.handleRequest(c.req.raw)
  } catch (err: unknown) {
    console.error('Error handling MCP request:', err)
    return c.json(
      {
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal server error',
        },
        id: null,
      },
      500,
    )
  } finally {
    await transport.close()
    await server.close()
  }
}

function buildMcpServer(requestSignal: AbortSignal): McpServer {
  const server = new McpServer({ name: 'chat-tools', version: '1.0.0' })

  server.registerTool(
    ToolNames.WEB_FETCH_TOOL_NAME,
    {
      description: TOOL_DESCRIPTIONS[ToolNames.WEB_FETCH_TOOL_NAME],
      inputSchema: webFetchQuerySchema.shape,
    },
    async (input, { signal }) => {
      const result = await fetchWeb(input, signal)
      return { content: [{ type: 'text' as const, text: formatJson(result) }] }
    },
  )

  server.registerTool(
    ToolNames.WEB_SEARCH_TOOL_NAME,
    {
      description: TOOL_DESCRIPTIONS[ToolNames.WEB_SEARCH_TOOL_NAME],
      inputSchema: webSearchSchema.shape,
    },
    async (input, { signal }) => {
      const result = await searchWeb(input, signal)
      return { content: [{ type: 'text' as const, text: formatJson(result) }] }
    },
  )

  server.registerTool(
    ToolNames.READ_FILE_TOOL_NAME,
    {
      description: TOOL_DESCRIPTIONS[ToolNames.READ_FILE_TOOL_NAME],
      inputSchema: z.strictObject(readFileFields),
    },
    async ({ path, ...input }) => {
      const result = await readWorkspaceFile({ ...input, filePath: path })
      if ('base64' in result) {
        const { base64, ...metadata } = result
        return {
          content: [
            { type: 'text' as const, text: formatJson(metadata) },
            {
              type: 'image' as const,
              data: base64,
              mimeType: metadata.mediaType,
            },
          ],
        }
      }
      return { content: [{ type: 'text' as const, text: formatJson(result) }] }
    },
  )

  server.registerTool(
    ToolNames.WRITE_FILE_TOOL_NAME,
    {
      description: TOOL_DESCRIPTIONS[ToolNames.WRITE_FILE_TOOL_NAME],
      inputSchema: z.strictObject(writeFileFields),
    },
    async ({ path, ...input }, { signal }) => {
      const result = await writeWorkspaceFile({
        ...input,
        filePath: path,
        signal: AbortSignal.any([signal, requestSignal]),
      })
      return { content: [{ type: 'text' as const, text: formatJson(result) }] }
    },
  )

  server.registerTool(
    ToolNames.EDIT_FILE_TOOL_NAME,
    {
      description: TOOL_DESCRIPTIONS[ToolNames.EDIT_FILE_TOOL_NAME],
      inputSchema: z.strictObject(editFileFields),
    },
    async ({ path, ...input }, { signal }) => {
      const result = await editWorkspaceFile({
        ...input,
        filePath: path,
        signal: AbortSignal.any([signal, requestSignal]),
      })
      return { content: [{ type: 'text' as const, text: formatJson(result) }] }
    },
  )

  server.registerTool(
    ToolNames.SHELL_TOOL_NAME,
    {
      description:
        'Run a (bash) shell command in the configured session workspace and return stdout/stderr.',
      inputSchema: z.strictObject(shellFields),
    },
    async (input, { signal }) => {
      const result = await runWorkspaceCommand({
        ...input,
        signal: AbortSignal.any([signal, requestSignal]),
      })
      return { content: [{ type: 'text' as const, text: result.output }] }
    },
  )

  return server
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
}
