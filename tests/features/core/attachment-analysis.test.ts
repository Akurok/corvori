import { analyzeLocalAttachment } from '@/lib/chat/analyze-local-attachment'
import { analyzeAttachment, ATTACHMENT_ANALYSIS_BYTES } from '@cv/core/attachment-analysis'
import { expect, test } from 'bun:test'

const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgMAAGsBAfwAAAAASUVORK5CYII=',
  ),
  (byte) => byte.charCodeAt(0),
)

test('parses the bytes consistently regardless of the upload MIME or name', async () => {
  const zip = new Uint8Array(22)
  zip.set([0x50, 0x4b, 0x05, 0x06])
  for (const type of ['', 'application/vnd.comicbook+zip', 'image/png']) {
    const file = new File([zip], 'comic.cbz', { type })
    expect(await analyzeLocalAttachment(file)).toEqual({
      kind: 'file',
      mediaType: 'application/octet-stream',
    })
  }
  const image = new File([png], 'photo.bin', { type: 'text/plain' })
  expect(analyzeLocalAttachment(image)).toBe(analyzeLocalAttachment(image))
  expect(await analyzeLocalAttachment(image)).toEqual({
    kind: 'image',
    mediaType: 'image/png',
    imageDimensions: { width: 1, height: 1 },
  })
})

test('identifies SVG by the XML root and keeps text and binary files distinct', async () => {
  const svg =
    '<?xml version="1.0"?><!-- cover --><svg xmlns="http://www.w3.org/2000/svg"/>'
  const file = (contents: string, name: string) =>
    analyzeLocalAttachment(new File([contents], name))
  expect(await file(svg, 'cover.bin')).toEqual({
    kind: 'image',
    mediaType: 'image/svg+xml',
  })
  const utf16 = new Uint8Array(Buffer.from('\uFEFF' + svg, 'utf16le'))
  expect(await analyzeLocalAttachment(new File([utf16], 'cover.svg')))
    .toMatchObject({ kind: 'image', mediaType: 'image/svg+xml' })
  for (const content of ['<svg/>', '<html>' + svg + '</html>']) {
    expect(await file(content, 'fake.svg')).toMatchObject({ kind: 'text' })
  }
  expect(await file('notes', 'notes.log')).toMatchObject({ kind: 'text' })
  expect(await file('binary\0', 'notes.log')).toMatchObject({ kind: 'file' })
})

test('matches MP4 and WebM headers without trusting filename extensions', async () => {
  const mp4 = await Bun.file('tests/browser/fixtures/media/clip.mp4').arrayBuffer()
  const webm = await Bun.file('tests/browser/fixtures/media/clip.webm')
    .arrayBuffer()
  for (
    const [bytes, mediaType] of [
      [mp4, 'video/mp4'],
      [webm, 'video/webm'],
    ] as const
  ) {
    expect(await analyzeLocalAttachment(new File([bytes], 'clip.bin'))).toEqual(
      {
        kind: 'video',
        mediaType,
      },
    )
  }
  expect(await analyzeLocalAttachment(new File(['bad video'], 'clip.mp4', {
    type: 'video/mp4',
  }))).toMatchObject({ kind: 'file' })
})

test('recognizes WAV and MP3 bytes even when upload metadata disagrees', async () => {
  const wav = new Uint8Array(Buffer.from('524946462400000057415645', 'hex'))
  const mp3 = new Uint8Array(Buffer.from('49443304000000000000fffb9064', 'hex'))
  for (const [bytes, mediaType] of [[wav, 'audio/wav'], [mp3, 'audio/mpeg']] as const) {
    const file = new File([bytes], 'clip.bin', { type: 'video/mp4' })
    expect(await analyzeLocalAttachment(file)).toEqual({ kind: 'file', mediaType })
  }
  const mislabeled = new File(['just bytes'], 'clip.mp3', { type: 'audio/mpeg' })
  expect(await analyzeLocalAttachment(mislabeled)).toMatchObject({
    mediaType: 'application/octet-stream',
  })
})

test('reads just the MPEG frame header after an oversized ID3 tag', async () => {
  const prefix = new Uint8Array(ATTACHMENT_ANALYSIS_BYTES)
  prefix.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0x10, 0, 0])
  const offset = ATTACHMENT_ANALYSIS_BYTES + 10
  const reads: [number, number][] = []
  await expect(analyzeAttachment({
    size: offset + 4,
    async read(start, end) {
      reads.push([start, end])
      return start === 0 ? prefix : new Uint8Array([0xff, 0xfb, 0x90, 0x64])
    },
  }, 'clip.bin')).resolves.toMatchObject({ mediaType: 'audio/mpeg' })
  expect(reads).toEqual([[0, ATTACHMENT_ANALYSIS_BYTES], [offset, offset + 4]])
})

test('reads only the bounded initial sample and permits a split UTF-8 character', async () => {
  const bytes = new Uint8Array(ATTACHMENT_ANALYSIS_BYTES).fill(0x61)
  bytes[bytes.length - 1] = 0xc3
  await expect(analyzeAttachment({
    size: bytes.length + 1,
    async read(start, end) {
      expect([start, end]).toEqual([0, ATTACHMENT_ANALYSIS_BYTES])
      return bytes
    },
  }, 'readme.txt')).resolves.toMatchObject({ kind: 'text' })
})
