import { parseNoteBlocks } from '@/lib/chat/note-blocks'
import { describe, expect, test } from 'bun:test'

describe('parseNoteBlocks', () => {
  test('extracts a single system-note block', () => {
    const input = '<system-note>\nShell uses the sandbox.\n</system-note>'
    expect(parseNoteBlocks(input)).toEqual([
      { kind: 'block', tag: 'system-note', content: 'Shell uses the sandbox.' },
    ])
  })

  test('extracts sibling system-note and system-reminder blocks', () => {
    const input = [
      '<system-note>',
      'Workspace bound to `/repo`.',
      '</system-note>',
      '',
      '<system-reminder>',
      'Re-verify earlier paths.',
      '</system-reminder>',
    ].join('\n')

    expect(parseNoteBlocks(input)).toEqual([
      { kind: 'block', tag: 'system-note', content: 'Workspace bound to `/repo`.' },
      { kind: 'block', tag: 'system-reminder', content: 'Re-verify earlier paths.' },
    ])
  })

  test('supports single-line blocks', () => {
    expect(parseNoteBlocks('<system-note>Current shell policy</system-note>')).toEqual([
      { kind: 'block', tag: 'system-note', content: 'Current shell policy' },
    ])
  })

  test('ignores closing tags inside fenced code blocks', () => {
    const input = [
      '<system-reminder>',
      'Example:',
      '```xml',
      '</system-reminder>',
      '```',
      'Still inside.',
      '</system-reminder>',
    ].join('\n')

    expect(parseNoteBlocks(input)).toEqual([
      {
        kind: 'block',
        tag: 'system-reminder',
        content: 'Example:\n```xml\n</system-reminder>\n```\nStill inside.',
      },
    ])
  })

  test('falls back to plain text for untagged or unclosed content', () => {
    expect(parseNoteBlocks('Plain **markdown** note')).toEqual([
      { kind: 'text', content: 'Plain **markdown** note' },
    ])

    expect(parseNoteBlocks('<system-note>\nNever closed')).toEqual([
      { kind: 'text', content: '<system-note>\nNever closed' },
    ])
  })

  test('preserves surrounding plain text alongside blocks', () => {
    const input = [
      'Intro text',
      '',
      '<system-note>',
      'Inside note',
      '</system-note>',
      '',
      'Outro text',
    ].join('\n')

    expect(parseNoteBlocks(input)).toEqual([
      { kind: 'text', content: 'Intro text' },
      { kind: 'block', tag: 'system-note', content: 'Inside note' },
      { kind: 'text', content: 'Outro text' },
    ])
  })
})
