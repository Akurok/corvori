import { ESLint } from 'eslint'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { CompletionRequest, CompletionTriggerKind, DidChangeTextDocumentNotification, DidOpenTextDocumentNotification, DocumentDiagnosticRequest, type ProtocolConnection } from 'vscode-languageserver-protocol/node'
import { projectRoot } from '~/scripts/runner/config'

import { createReport, percentiles } from './report'
import { withTypeScriptServer } from './typescriptLsp'

const cases = [
  {
    name: 'toolkit bindings',
    path: 'packages/client/src/components/chat/toolkits/toolkit-bindings.tsx',
    tag: 'Input',
    anchor: 'onValueChange={setValue}',
    expected: 'onKeyDown',
    prefixes: ['onKeyD', 'onKeyDo', 'onKeyDow'],
  },
  {
    name: 'chat session composer',
    path: 'packages/client/src/components/chat/chat-session-view.tsx',
    tag: 'ChatComposer',
    anchor: 'onSubmit={handleSubmit}',
    expected: 'stopDisabled',
    prefixes: ['stopDis', 'stopDisa', 'stopDisab'],
  },
]

type Scenario = typeof cases[number]
type Edit = ReturnType<typeof createEdits>[number]
const sampleCount = 10

export async function runEditor() {
  const report = createReport('editor', { samplesPerOperation: sampleCount })
  try {
    for (const scenario of cases) {
      const filePath = join(projectRoot, scenario.path)
      const uri = pathToFileURL(filePath).href
      const source = await readFile(filePath, 'utf8')
      const edits = createEdits(source, scenario)
      const completion = await withTypeScriptServer((server) =>
        measureCompletions(server, uri, edits, scenario.expected)
      )
      report.record({
        scenario: scenario.name,
        operation: 'completion',
        ...summary(completion),
      })

      const diagnostics = await withTypeScriptServer((server) =>
        measureTypeScriptDiagnostics(server, uri, edits)
      )
      report.record({
        scenario: scenario.name,
        operation: 'typescript diagnostic',
        ...summary(diagnostics),
      })

      const lint = await measureESLint(filePath, edits)
      report.record({
        scenario: scenario.name,
        operation: 'eslint diagnostic',
        ...summary(lint),
      })
    }
    await report.writeReport()
  } catch (error) {
    await report.writeReport(error)
    throw error
  }
}

function createEdits(source: string, scenario: Scenario) {
  const tree = ts.createSourceFile(scenario.path, source,
    ts.ScriptTarget.Latest, true)
  const attribute = findAttribute(tree, scenario)
  assert.ok(attribute, `Missing ${scenario.expected} in ${scenario.name}`)
  const start = attribute.getStart()
  const end = attribute.getEnd()
  const { line, character } = tree.getLineAndCharacterOfPosition(start)
  return Array.from({ length: sampleCount + 1 }, (_, index) => {
    const prefix = scenario.prefixes[index % scenario.prefixes.length]
    return {
      text: `${source.slice(0, start)}${prefix}${source.slice(end)}`,
      position: { line, character: character + prefix.length },
    }
  })
}

function findAttribute(
  node: ts.Node,
  scenario: Scenario,
): ts.JsxAttribute | undefined {
  const isOpeningTag = ts.isJsxOpeningElement(node)
    || ts.isJsxSelfClosingElement(node)
  if (isOpeningTag && node.tagName.getText() === scenario.tag) {
    const { properties } = node.attributes
    const hasAnchor = properties.some((property) =>
      property.getText() === scenario.anchor
    )
    if (hasAnchor) {
      return properties.find((property): property is ts.JsxAttribute =>
        ts.isJsxAttribute(property)
        && property.name.getText() === scenario.expected
      )
    }
  }
  return node.forEachChild((child) => findAttribute(child, scenario))
}

async function measureCompletions(
  server: ProtocolConnection,
  uri: string,
  edits: Edit[],
  expected: string,
) {
  return measureTypeScript(server, uri, edits, async ({ position }) => {
    const result = await server.sendRequest(CompletionRequest.type, {
      textDocument: { uri },
      position,
      context: { triggerKind: CompletionTriggerKind.Invoked },
    })
    const items = Array.isArray(result) ? result : result?.items ?? []
    const suggested = items.some(({ label }) =>
      label.replace(/\?$/, '') === expected
    )
    assert.ok(suggested,
      `Missing completion ${expected} at ${position.line + 1}:${
        position.character + 1
      } (received ${items.length} items)`)
  })
}

async function measureTypeScriptDiagnostics(
  server: ProtocolConnection,
  uri: string,
  edits: Edit[],
) {
  return measureTypeScript(server, uri, edits, async ({ position }) => {
    const result = await server.sendRequest(DocumentDiagnosticRequest.type, {
      textDocument: { uri },
    })
    assert.equal(result.kind, 'full')
    const reported = result.items.some(({ range }) =>
      range.start.line === position.line
    )
    assert.ok(reported, 'Missing TypeScript diagnostic for the incomplete prop')
  })
}

async function measureTypeScript(
  server: ProtocolConnection,
  uri: string,
  edits: Edit[],
  request: (edit: Edit) => Promise<void>,
) {
  const samples: number[] = []
  for (const [index, edit] of edits.entries()) {
    const version = index + 1
    const start = performance.now()
    if (version === 1) {
      await server.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: {
          uri,
          version,
          languageId: 'typescriptreact',
          text: edit.text,
        },
      })
    } else {
      await server.sendNotification(DidChangeTextDocumentNotification.type, {
        textDocument: { uri, version },
        contentChanges: [{ text: edit.text }],
      })
    }
    await request(edit)
    samples.push(performance.now() - start)
  }
  return samples
}

async function measureESLint(filePath: string, edits: Edit[]) {
  const eslint = new ESLint({ cwd: projectRoot })
  const samples: number[] = []
  for (const { text } of edits) {
    const source = `${text}\nconst unusedEditorPerfProbe = true\n`
    const start = performance.now()
    const [result] = await eslint.lintText(source, { filePath })
    samples.push(performance.now() - start)
    const reported = result.messages.some(({ ruleId, message }) =>
      ruleId === 'unused-imports/no-unused-vars'
      && message.includes('unusedEditorPerfProbe')
    )
    assert.ok(reported, 'Missing ESLint diagnostic for the unused variable')
  }
  return samples
}

function summary([coldMs, ...warm]: number[]) {
  return { coldMs: +coldMs.toFixed(1), ...percentiles(warm) }
}
