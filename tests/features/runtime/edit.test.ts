/// <reference types="bun-types" />
import { applyEdits, createUnifiedDiff, isUnchangedWrite } from '@cv/core/workspace/edit'
import { describe, expect, test } from 'bun:test'

describe('workspace edit helper', () => {
  test('applies multiple edits against the original content', () => {
    const content = 'alpha\nbeta\ngamma\n'

    expect(
      applyEdits(
        content,
        [
          { oldText: 'alpha\n', newText: 'beta\n' },
          { oldText: 'beta\n', newText: 'BETA\n' },
        ],
        'file.txt',
      ),
    ).toBe('beta\nBETA\ngamma\n')
  })

  test('reports duplicate oldText with occurrence count', () => {
    expect(() =>
      applyEdits(
        'static gboolean on_drag();\nstatic gboolean on_drag() {}\n',
        [
          {
            oldText: 'static gboolean on_drag(',
            newText: 'static void replacement(',
          },
        ],
        'monitor.c',
      )
    ).toThrow(
      'Found 2 occurrences of the text in monitor.c. The text must be unique.',
    )
  })

  test('rejects overlapping edits before making replacements', () => {
    expect(() =>
      applyEdits(
        'one\ntwo\nthree\n',
        [
          { oldText: 'one\ntwo\n', newText: 'ONE\nTWO\n' },
          { oldText: 'two\nthree\n', newText: 'TWO\nTHREE\n' },
        ],
        'file.txt',
      )
    ).toThrow(
      'edits[0] and edits[1] overlap in file.txt. Merge them into one edit or target disjoint regions.',
    )
  })

  test('emits a unified hunk with context for an insertion', () => {
    expect(
      createUnifiedDiff(
        'monitor.c',
        '#include "monitor.h"\n//\n// Definitions\n',
        '#include "monitor.h"\n#include "buttonbar.h"\n//\n// Definitions\n',
      ),
    ).toBe(
      `--- monitor.c
+++ monitor.c
@@ -1,3 +1,4 @@
 #include "monitor.h"
+#include "buttonbar.h"
 //
 // Definitions`,
    )
  })

  test('emits a unified hunk with context for a deletion', () => {
    expect(
      createUnifiedDiff('file.txt', 'alpha\nbeta\ngamma\n', 'alpha\ngamma\n'),
    ).toBe(
      `--- file.txt
+++ file.txt
@@ -1,3 +1,2 @@
 alpha
-beta
 gamma`,
    )
  })

  test('splits distant changes into separate hunks', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`)
    const original = lines.join('\n')
    const updated = lines
      .map((line, i) => i === 2 ? 'CHANGED 3' : i === 16 ? 'CHANGED 17' : line)
      .join('\n')

    const diff = createUnifiedDiff('big.txt', original, updated)
    const headers = diff.split('\n').filter((l) => l.startsWith('@@'))

    expect(headers).toEqual(['@@ -1,6 +1,6 @@', '@@ -14,7 +14,7 @@'])
    expect(diff).toContain('-line 3')
    expect(diff).toContain('+CHANGED 3')
    expect(diff).toContain('-line 17')
    expect(diff).toContain('+CHANGED 17')
    // Untouched distant lines are not part of either hunk.
    expect(diff).not.toContain(' line 10')
  })

  test('diffs distant changes in large files with minimal hunks', () => {
    const lines = Array.from({ length: 5_000 }, (_, i) => `line ${i + 1}`)
    const original = `${lines.join('\n')}\n`
    const updatedLines = [...lines]
    updatedLines[5] = 'UPDATED 6'
    updatedLines[4_990] = 'UPDATED 4991'
    const updated = `${updatedLines.join('\n')}\n`

    const diff = createUnifiedDiff('large.ts', original, updated)
    const headers = diff.split('\n').filter((line) => line.startsWith('@@'))

    expect(headers).toEqual(['@@ -3,7 +3,7 @@', '@@ -4988,7 +4988,7 @@'])
    expect(diff).toContain('-line 6')
    expect(diff).toContain('+UPDATED 6')
    expect(diff).toContain('-line 4991')
    expect(diff).toContain('+UPDATED 4991')
    expect(diff).not.toContain(' line 2500')
  })

  test('falls back cleanly when edit distance exceeds the Myers cap', () => {
    const original = Array.from({ length: 2_100 }, (_, i) => `old ${i}`).join(
      '\n',
    )
    const updated = Array.from({ length: 2_100 }, (_, i) => `new ${i}`).join(
      '\n',
    )

    const diff = createUnifiedDiff('rewrite.txt', original, updated)

    expect(diff).toContain('@@ -1,2100 +1,2100 @@')
    expect(diff).toContain('-old 0')
    expect(diff).toContain('+new 2099')
  })

  test('applies mixed exact and fuzzy edits and detects fuzzy duplicates', () => {
    const content = 'const a = “hello”\nconst b = 1\n'
    expect(
      applyEdits(
        content,
        [
          { oldText: 'const a = "hello"', newText: 'const a = "hi"' },
          { oldText: 'const b = 1', newText: 'const b = 2' },
        ],
        'mixed.ts',
      ),
    ).toBe('const a = "hi"\nconst b = 2\n')

    expect(() =>
      applyEdits(
        'const x = "same"\nconst x = “same”\n',
        [{ oldText: 'const x = "same"', newText: 'const x = "other"' }],
        'dup.ts',
      )
    ).toThrow('Found 2 occurrences of the text in dup.ts.')
  })

  test('maps fuzzy and exact edits back to the untouched source', () => {
    const source = 'keep “α” — ①  \nﬀ “x”  \nlast = 1\n'
    const edits = [
      { oldText: 'last = 1', newText: 'last = 2' },
      { oldText: '"x"', newText: '"y"' },
    ]
    expect(applyEdits(source, edits, 'mixed')).toBe(
      'keep “α” — ①  \nﬀ "y"  \nlast = 2\n',
    )
    expect(applyEdits(source, [
      { oldText: 'ff "x"\r\nlast', newText: 'next' },
    ], 'mixed')).toBe('keep “α” — ①  \nnext = 1\n')
  })

  test('rejects ambiguous or missing whitespace without inserting text', () => {
    const edit = [{ oldText: '  ', newText: 'X' }]
    expect(() => applyEdits('abc', edit, 'file')).toThrow('Could not find')
    expect(() => applyEdits('x  x  ', edit, 'file')).toThrow('Found 2')
    expect(applyEdits('a  b', edit, 'file')).toBe('aXb')
    expect(() => applyEdits('foobar', [{ oldText: 'foo ', newText: 'x' }], 'file'))
      .toThrow('Could not find')
  })

  test('counts overlapping matches and refuses partial Unicode expansions', () => {
    const edit = [{ oldText: 'aa', newText: 'b' }]
    expect(() => applyEdits('aaa', edit, 'file')).toThrow('Found 2')
    expect(() => applyEdits('ａaａ', edit, 'file')).toThrow('Found 2')
    expect(() => applyEdits('aﬁb', [{ oldText: 'i', newText: 'X' }], 'file')).toThrow(
      'Could not find',
    )
  })
})

describe('isUnchangedWrite', () => {
  test('detects identical content', () => {
    expect(isUnchangedWrite('alpha\nbeta\n', 'alpha\nbeta\n')).toBe(true)
  })

  test('ignores line-ending and BOM differences', () => {
    expect(isUnchangedWrite('alpha\r\nbeta\r\n', 'alpha\nbeta\n')).toBe(true)
    expect(isUnchangedWrite('﻿alpha\n', 'alpha\n')).toBe(true)
  })

  test('reports a real content change', () => {
    expect(isUnchangedWrite('alpha\nbeta\n', 'alpha\nBETA\n')).toBe(false)
  })
})
