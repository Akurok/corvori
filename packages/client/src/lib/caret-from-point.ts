export type CaretPoint = { node: Node; offset: number }

/** Returns the browser's text boundary at a viewport point. */
export function caretFromPoint(
  document: Document,
  x: number,
  y: number,
): CaretPoint | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null
  }
  if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y)
    return range
      ? { node: range.startContainer, offset: range.startOffset }
      : null
  }
  const position = doc.caretPositionFromPoint?.(x, y)
  return position ? { node: position.offsetNode, offset: position.offset } : null
}
