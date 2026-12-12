import '@/globals.css'
import { DocumentChecklist } from '@/components/documents/checklist'
import { DocumentIds, Embed } from '@/components/documents/nodes'
import { reconcile } from '@/components/documents/synchronization'
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown, setEditorMarkdown } from '@/lib/tiptap/serialize'
import { writingTarget } from '@/lib/tiptap/writing-target'
import { validBlocks } from '@cv/core/document-steps'
import { blockText, chunkBlocks, mergeBlocks, paragraph } from '@cv/core/documents'
import { EditorContent, useEditor } from '@tiptap/react'
import { useState } from 'react'

const chunks = chunkBlocks(
  Array.from({ length: 5000 }, (_, i) =>
    paragraph(
      'Paragraph ' + i + ' '
        + 'The old ferry slowly crossed the harbor at dawn. '.repeat(2),
    )),
)
export default function DocumentsFixture() {
  const [report, setReport] = useState('')
  const editor = useEditor({
    extensions: [
      ...editorKit({
        paragraphBlocks: true,
        tables: true,
        math: 'off',
        trailingLines: false,
      }),
      DocumentIds,
      DocumentChecklist,
      Embed,
    ],
    immediatelyRender: false,
  })
  function verify() {
    if (!editor) return
    const a = paragraph('Before')
    const b = paragraph('The ferry')
    const c = paragraph('After')
    reconcile(editor, [a, b, c])
    editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 5)
    const target = writingTarget(editor)
    reconcile(editor, [
      paragraph('More', a.attrs!.uid),
      b,
      paragraph('End', c.attrs!.uid),
    ])
    target.replace('last ')
    const inserted = editor.state.doc.child(1).textContent
    editor.commands.undo()
    const undone = editor.state.doc.textContent
    editor.commands.setTextSelection({ from: 6, to: 9 })
    const stale = writingTarget(editor)
    editor.view.dispatch(editor.state.tr.insertText('change', 7))
    let rejected = false
    try {
      stale.range()
    } catch {
      rejected = true
    }
    stale.release()
    const source =
      '# Chapter\n\n**Hello** <custom-note>keep</custom-note>\n\n| title | author |\n| --- | --- |\n| novel | Mara |'
    setEditorMarkdown(editor, source)
    const valid = validBlocks(editor.getJSON().content!)
    const markdown = serializeDocumentToMarkdown(editor)
    setReport(JSON.stringify({ inserted, undone, rejected, valid, markdown }))
  }
  function measure() {
    if (!editor) return
    const base = chunks.slice(0, 3).flat()
    reconcile(editor, base)
    const start = performance.now()
    const timings = []
    for (let i = 0; i < 34; i++) {
      const before = performance.now()
      editor.view.dispatch(editor.state.tr.insertText('x', 2))
      if (i > 3) timings.push(performance.now() - before)
    }
    timings.sort((a, b) => a - b)
    const modified = editor.getJSON().content!
    const remote = base.slice()
    remote[1] = paragraph('remote', base[1].attrs!.uid)
    const result = mergeBlocks(base, modified, remote)!
    reconcile(editor, result)
    setReport(
      JSON.stringify({
        ms: performance.now() - start,
        median: timings[15],
        p95: timings[28],
        words: chunks.flat().map(blockText).join(' ').split(/\s+/).length,
        first: editor.state.doc.firstChild?.textContent,
        second: editor.state.doc.child(1).textContent,
      }),
    )
  }
  return (
    <>
      <button onClick={verify}>Verify</button>
      <button onClick={measure}>Measure</button>
      <output>{report}</output>
      <EditorContent editor={editor} />
    </>
  )
}
