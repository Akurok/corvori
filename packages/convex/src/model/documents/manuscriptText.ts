import type { Block } from '@cv/core/documents'

const markers = new Map([
  ['bold', '**'],
  ['italic', '*'],
  ['strike', '~~'],
  ['code', String.fromCharCode(96)],
])

// Offset is a ProseMirror position relative to the beginning of the top-level node.
function render(
  node: Block,
  position: { value: number },
  from: number,
  to: number,
): string {
  const pos = position.value
  if (node.text !== undefined) {
    position.value += node.text.length
    if (pos >= to || position.value <= from) return ''
    let text = node.text.slice(Math.max(0, from - pos), to - pos)
    for (const mark of node.marks ?? []) {
      const delim = markers.get(mark.type)
      if (delim) text = delim + text + delim
      if (mark.type === 'link') text = '[' + text + '](' + mark.attrs?.href + ')'
    }
    return text
  }
  position.value++
  if (
    node.type === 'hardBreak' || node.type === 'horizontalRule'
    || node.type === 'documentEmbed'
  ) {
    if (pos < from || pos >= to) return ''
    if (node.type === 'documentEmbed') return String(node.attrs?.title ?? '')
    return node.type === 'hardBreak' ? '\n' : '---'
  }
  const children = (node.content ?? []).map(child => render(child, position, from, to))
  position.value++
  if (pos >= to || position.value <= from) return ''
  const prefix = pos >= from
  const suffix = position.value <= to
  const body = children.join('')
  switch (node.type) {
    case 'heading':
      return (prefix
        ? '#'.repeat(Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))) + ' '
        : '') + body
    case 'codeBlock':
      return (prefix ? '~~~\n' : '') + body + (suffix ? '\n~~~' : '')
    case 'blockquote':
      return (prefix ? '> ' : '') + children.join('\n> ')
    case 'tableRow':
      return children.join(' | ')
    case 'table':
      return children.join('\n')
    case 'orderedList':
    case 'bulletList':
      return children.map((item, index) => {
        if (!item) return ''
        const marker = node.type === 'orderedList'
          ? (index + Number(node.attrs?.start ?? 1)) + '. '
          : '- '
        return (prefix ? marker : '') + item
      }).filter(Boolean).join('\n')
    default:
      return body
  }
}

export function manuscriptText(block: Block, from = 0, to = Infinity) {
  return render(block, { value: 0 }, from, to)
}
