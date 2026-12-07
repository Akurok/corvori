import { buildProviderHistory } from '@cv/convex/model/stream/history'
import { attachmentToModelOutput } from '@cv/convex/model/tool/attachments'
import { ATTACHMENT_IMAGE_BYTE_LIMIT, FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import { describe, expect, test } from 'bun:test'
import sharp from 'sharp'
import { attachmentHistoryCtx, attachmentMessage, firstContentPart, providerData } from '~/tests/helpers/provider-history'

describe('provider attachment history', () => {
  test('describes text attachments without reading their contents', async () => {
    const message = attachmentMessage('att_text', 'text/plain', 'notes.txt')
    const ctx = attachmentHistoryCtx({
      message,
      attachment: {
        storageId: 'blob_text',
        mediaType: 'text/plain',
        filename: 'notes.txt',
        byteLength: 11,
      },
      blobs: { blob_text: new Blob(['hello\nworld']) },
    })

    const history = await buildProviderHistory(ctx, providerData(), [])

    expect(history).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              '<attachment reference="attachment:att_text/notes.txt" filename="notes.txt" mediaType="text/plain" bytes="11">\n' +
              'Use read_attachment with this reference to read its contents.\n' +
              '</attachment>',
          },
        ],
      },
    ])
  })

  test('embeds a complete UTF-8 attachment at the byte limit', async () => {
    const message = attachmentMessage('att_md', 'application/octet-stream',
      'README.md')
    const content = 'é'.repeat(FILE_TEXT_MAX_BYTES / 2)
    const ctx = attachmentHistoryCtx({
      message,
      attachment: {
        storageId: 'blob_md',
        mediaType: 'application/octet-stream',
        filename: 'README.md',
        byteLength: FILE_TEXT_MAX_BYTES,
      },
      blobs: { blob_md: new Blob([content]) },
    })

    const history = await buildProviderHistory(ctx, providerData(message._id),
      [])
    expect(history[0]?.content).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('attachment:att_md/README.md'),
      },
      {
        type: 'text',
        text: `<file path="attachment:att_md/README.md">\n${content}\n</file>`,
      },
    ])
  })

  test('keeps malformed UTF-8 text local', async () => {
    const message = attachmentMessage('att_text', 'text/plain', 'bad.txt')
    const ctx = attachmentHistoryCtx({
      message,
      attachment: {
        storageId: 'blob_text',
        mediaType: 'text/plain',
        filename: 'bad.txt',
        byteLength: 2,
      },
      blobs: { blob_text: new Blob([new Uint8Array([0xc3, 0x28])]) },
    })
    const history = await buildProviderHistory(ctx, providerData(message._id),
      [])
    expect(history[0]?.content).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('attachment:att_text/bad.txt'),
      },
    ])
  })

  test('uses the preview of a large image for history and explicit reads', async () => {
    const message = attachmentMessage('attpng', 'image/png', 'pixel.png')
    const preview = await makeImage(1000, 20, 'jpeg')
    const ctx = attachmentHistoryCtx({
      message,
      attachment: {
        storageId: 'blob_png',
        byteLength: 6 * ATTACHMENT_IMAGE_BYTE_LIMIT,
        previewStorageId: 'blob_preview',
        previewMediaType: 'image/jpeg',
        previewByteLength: preview.length,
        mediaType: 'image/png',
        filename: 'pixel.png',
      },
      blobs: { blob_preview: new Blob([preview]) },
    })
    const base64 = preview.toString('base64')
    const history = await buildProviderHistory(ctx, providerData(message._id),
      [])

    expect(history[0]?.content).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('attachment:attpng/pixel.png'),
      },
      {
        type: 'file',
        mediaType: 'image/jpeg',
        filename: 'pixel.png',
        data: { type: 'url', url: new URL(`data:image/jpeg;base64,${base64}`) },
      },
    ])

    const output = {
      kind: 'image' as const,
      reference: 'attachment:attpng/pixel.png',
      filename: 'pixel.png',
      mediaType: 'image/png',
      byteLength: 6 * ATTACHMENT_IMAGE_BYTE_LIMIT,
    }
    const modelOutput = await attachmentToModelOutput(ctx, output)
    expect(modelOutput).toMatchObject({
      type: 'content',
      value: [
        { type: 'text' },
        {
          type: 'file',
          mediaType: 'image/jpeg',
          data: { type: 'data', data: base64 },
        },
      ],
    })
  })

  test('keeps images over the pixel or byte limit local', async () => {
    const message = attachmentMessage('att_png', 'image/png', 'pixel.png')
    const wide = await makeImage(1001, 20, 'png')
    const small = await makeImage(20, 20, 'png')
    for (const blob of [
      new Blob([wide]),
      new Blob([
        small,
        new Uint8Array(ATTACHMENT_IMAGE_BYTE_LIMIT - small.length),
      ]),
    ]) {
      const ctx = attachmentHistoryCtx({
        message,
        attachment: {
          storageId: 'blob_png',
          mediaType: 'image/png',
          filename: 'pixel.png',
          byteLength: blob.size,
        },
        blobs: { blob_png: blob },
      })
      const history = await buildProviderHistory(ctx, providerData(message._id),
        [])
      expect(history[0]?.content).toEqual([
        {
          type: 'text',
          text: expect.stringContaining('attachment:att_png/pixel.png'),
        },
      ])
    }
  })

  for (const [filename, mediaType] of [
    ['doc.pdf', 'application/pdf'],
    ['app.AppImage', 'application/octet-stream'],
  ]) {
    test(`keeps ${filename} local even in the active turn`, async () => {
      const message = attachmentMessage('att_binary', mediaType, filename)
      const ctx = attachmentHistoryCtx({
        message,
        attachment: { storageId: 'blob_binary', mediaType, filename },
        blobs: {},
        readBlob: () => {
          throw new Error('unexpected blob read')
        },
      })

      const history = await buildProviderHistory(ctx, providerData(message._id),
        [])
      expect(history[0]?.content).toEqual([
        {
          type: 'text',
          text: expect.stringContaining(`attachment:att_binary/${filename}`),
        },
      ])
    })
  }

  test('escapes attachment filenames in file block paths', async () => {
    const filename = 'bad"\n<name>.txt'
    const message = attachmentMessage('att_escape', 'text/plain', filename)
    const ctx = attachmentHistoryCtx({
      message,
      attachment: {
        storageId: 'blob_escape',
        mediaType: 'text/plain',
        filename,
        byteLength: 7,
      },
      blobs: { blob_escape: new Blob(['content']) },
    })

    const history = await buildProviderHistory(ctx, providerData(), [])

    expect(history).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              '<attachment reference="attachment:att_escape/bad%22%0A%3Cname%3E.txt" filename="bad&quot; &lt;name&gt;.txt" mediaType="text/plain" bytes="7">\n' +
              'Use read_attachment with this reference to read its contents.\n' +
              '</attachment>',
          },
        ],
      },
    ])
  })

  test('keeps large text attachments out of provider context', async () => {
    const message = attachmentMessage('att_long', 'text/plain', 'long.txt')
    const ctx = attachmentHistoryCtx({
      message,
      attachment: {
        storageId: 'blob_long',
        mediaType: 'text/plain',
        filename: 'long.txt',
        byteLength: 50_001,
      },
      blobs: { blob_long: new Blob(['x'.repeat(50_001)]) },
    })

    const history = await buildProviderHistory(ctx, providerData(message._id),
      [])
    const part = firstContentPart(history)

    expect(part?.type).toBe('text')
    expect(part?.type === 'text' && part.text.includes('bytes="50001"')).toBe(
      true,
    )
    expect(part?.type === 'text' && part.text.includes('x'.repeat(100))).toBe(
      false,
    )
  })
})

async function makeImage(
  width: number,
  height: number,
  format: 'png' | 'jpeg',
) {
  return sharp({
    create: { width, height, channels: 3, background: '#456789' },
  })
    .toFormat(format).toBuffer()
}
