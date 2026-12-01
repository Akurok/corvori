import { collectDocText, offsetAt } from '@/lib/tiptap/interpreter-doc'
import { isInCodeContext } from '@/lib/tiptap/interpreter-syntax'
import { caretLine } from '@/lib/tiptap/lines'
import { parse } from '@cv/core/interpreter/parse'
import type { EditorState } from '@tiptap/pm/state'

type Closer = '#end' | '#then' | '#endif'

/** Returns the closer requested by typing the last character or pressing Enter. */
function expectedCloser(before: string, typed: string): Closer | undefined {
  if (typed) return before + typed === '#eval' ? '#end' : undefined
  if (/^[ \t]*#(?:if|elif)[ \t]*$/.test(before)) return '#then'
  if (/^[ \t]*#if[ \t]+\S/.test(before)) return '#endif'
}

/** Finds a branch or closer while reserving #endif lines for nested blocks. */
function hasConditionalBoundary(before: string, after: string): boolean {
  let pending = 0
  for (const { type } of parse(before)) {
    if (type === 'if') pending++
    if (type === 'endif') pending = Math.max(0, pending - 1)
  }
  for (const { type } of parse(after)) {
    if (type === 'if') pending++
    if (pending === 0 && (type === 'elif' || type === 'else')) return true
    if (type !== 'endif') continue
    if (pending === 0) return true
    pending--
  }
  return false
}

/** Checks the closer belongs to this opener, even across paragraph breaks. */
function hasCloser(closer: Closer, before: string, after: string): boolean {
  if (closer === '#endif') return hasConditionalBoundary(before, after)
  // A later block of the same kind owns its own closer.
  const boundary = closer === '#end'
    ? /^[ \t]*(#eval|#end)[ \t]*$/m
    : /^[ \t]*(#if|#elif|#then)[ \t]*$/m
  return boundary.exec(after)?.[1] === closer
}

/** Returns a scaffold only at the end of a directive still missing its closer. */
export function missingInterpreterCloser(state: EditorState, typed: string) {
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type.name === 'codeBlock') return
  const line = caretLine(state)
  if (!line || line.after.trim()) return

  const closer = expectedCloser(line.before, typed)
  if (!closer) return
  const map = collectDocText(state.doc)
  const start = offsetAt(map, line.start)
  if (isInCodeContext(map.text, start)) return

  const before = map.text.slice(0, start)
  const end = offsetAt(map, line.start + line.text.length)
  const after = map.text.slice(end + 1)
  if (!hasCloser(closer, before, after)) return closer
}
