/// <reference types="bun-types" />
import { type FileItem, isTextFileItem } from '@/hooks/file-previews'
import { readAttachmentTextPreview, readTextPreview } from '@/lib/text-file-preview'
import { describe, expect, mock, spyOn, test } from 'bun:test'

function fileItem(
  name: string,
  type: string,
  url = 'data:text/plain,hello',
): FileItem {
  return { id: name, url, file: new File([], name, { type }) }
}

describe('text file viewer', () => {
  test('recognizes text MIME types and filenames without treating images as text', () => {
    expect(isTextFileItem(fileItem('notes.txt', 'text/plain'))).toBe(true)
    expect(isTextFileItem(fileItem('README.md', ''))).toBe(true)
    expect(isTextFileItem(fileItem('icon.svg', 'image/svg+xml'))).toBe(false)
    expect(isTextFileItem(fileItem('photo.png', 'image/png'))).toBe(false)
  })

  test('bounds streamed previews and preserves UTF-8 character boundaries', async () => {
    const content = 'abcd😀rest'
    const result = await readTextPreview(
      `data:text/plain;charset=utf-8,${encodeURIComponent(content)}`,
      new AbortController().signal,
      6,
    )

    expect(result).toEqual({
      text: 'abcd',
      shownBytes: 4,
      truncated: true,
    })
  })

  test('reads a complete short preview', async () => {
    const result = await readTextPreview(
      'data:text/plain;charset=utf-8,one%0Atwo',
      new AbortController().signal,
      64,
    )

    expect(result).toEqual({
      text: 'one\ntwo',
      shownBytes: 7,
      truncated: false,
    })
  })

  test('shows the readable parts of an attachment with malformed UTF-8', async () => {
    const url = 'data:text/plain,%80first%0Asecond%FF%0Athird'
    const { signal } = new AbortController()

    expect(
      await Array.fromAsync(readAttachmentTextPreview(url, signal)),
    ).toEqual([
      { text: '�first\nsecond�\nthird', shownBytes: 20, truncated: false },
    ])
    await expect(readTextPreview(url, signal)).rejects.toBeInstanceOf(TypeError)
  })

  test('cancels the unread stream when a partial preview is discarded', async () => {
    const file = new File([], 'large.log')
    const cancel = mock()
    using _stream = spyOn(file, 'stream').mockReturnValue(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(64 * 1024 + 1).fill(97))
        },
        cancel,
      }),
    )
    const pages = readAttachmentTextPreview(file, new AbortController().signal)

    try {
      const { value } = await pages.next()
      expect(value).toMatchObject({ shownBytes: 64 * 1024, truncated: true })
      expect(cancel).not.toHaveBeenCalled()
    } finally {
      await pages.return()
    }
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  test('normalizes loopback storage URLs to the remote browser host when fetching previews', async () => {
    const previousWindow = globalThis.window
    const requests: string[] = []
    using _fetch = spyOn(globalThis, 'fetch').mockImplementation(
      (async (input: RequestInfo | URL) => {
        requests.push(String(input))
        return new Response('{"ok":true}', { status: 200 })
      }) as typeof fetch,
    )
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { origin: 'http://192.168.1.10:5173' } },
    })

    try {
      const result = await readTextPreview(
        'http://127.0.0.1:3210/api/storage/tool-output',
        new AbortController().signal,
        1024,
      )
      expect(result).toEqual({
        text: '{"ok":true}',
        shownBytes: 11,
        truncated: false,
      })
      expect(requests).toEqual([
        'http://192.168.1.10:3210/api/storage/tool-output',
      ])
    } finally {
      if (previousWindow === undefined) {
        Reflect.deleteProperty(globalThis, 'window')
      } else {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: previousWindow,
        })
      }
    }
  })
})
