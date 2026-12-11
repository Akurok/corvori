import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { confirm, confirmImage } from '@cv/convex/actions/attachments'
import type { ConfirmedAttachment } from '@cv/convex/model/attachments/confirmUpload'
import { confirmWithDimensions, prepareConfirmation } from '@cv/convex/model/attachments/files'
import { attachmentProviderImage } from '@cv/convex/model/attachments/providerContent'
import type { ConfirmAttachmentArgs } from '@cv/convex/validators/attachments'
import { ATTACHMENT_ANALYSIS_BYTES } from '@cv/core/attachment-analysis'
import { ATTACHMENT_IMAGE_TARGET_BYTES } from '@cv/core/const'
import { thumbnailImage } from '@cv/sidecar/io/image'
import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import sharp from 'sharp'
import { skillsDatabase } from '~/tests/helpers/skills-db'

type UploadHandler<T> = {
  _handler: (ctx: ActionCtx, args: T) => Promise<ConfirmedAttachment>
}

const confirmUpload =
  (confirm as unknown as UploadHandler<ConfirmAttachmentArgs>)._handler
const confirmOldImage =
  (confirmImage as unknown as UploadHandler<
    ConfirmAttachmentArgs & {
      mediaType: string
      previewStorageId: Id<'_storage'>
    }
  >)._handler
const args: ConfirmAttachmentArgs = {
  sessionId: 'session' as Id<'sessions'>,
  pendingSend: { id: 'send' as Id<'attachmentSends'>, occurrenceId: 'file' },
  storageId: 'upload' as Id<'_storage'>,
  filename: 'upload.cbz',
}
const originalUrl = 'https://storage.example.test/upload'
const subject = 'uploader'
const owner = 'owner'
const previewId = 'server-thumbnail' as Id<'_storage'>

function fixture(bytes: Uint8Array<ArrayBuffer>) {
  const { ctx, rows, db } = skillsDatabase()
  rows('users').push({ _id: owner, subject })
  rows('sessions').push({ _id: args.sessionId, ownerId: owner })
  rows('userSessions').push({
    _id: 'member',
    userId: owner,
    sessionId: args.sessionId,
    role: 'owner',
  })
  rows('attachmentSends').push({
    _id: args.pendingSend.id,
    sessionId: args.sessionId,
    senderId: owner,
    expiresAt: Date.now() + 60_000,
    slots: [{ occurrenceId: 'file' }],
  })
  let preview: Blob | undefined
  Object.assign(db, {
    system: {
      get: async (_table: string, id: Id<'_storage'>) =>
        id === args.storageId
          ? { size: bytes.length, contentType: 'image/png' }
          : preview && { size: preview.size, contentType: preview.type },
    },
  })
  const auth = { getUserIdentity: async () => ({ subject }) }
  const getUrl = mock(async () => originalUrl)
  const runMutation = mock((
    _ref,
    input: Parameters<typeof confirmWithDimensions>[1],
  ) => confirmWithDimensions(Object.assign(ctx, { auth }) as typeof ctx, input))
  const action = {
    auth,
    runQuery: (
      _ref: unknown,
      input: Parameters<typeof prepareConfirmation>[1],
    ) => prepareConfirmation(ctx, input),
    runMutation,
    storage: {
      getUrl,
      get: async () => preview,
      store: async (blob: Blob) => {
        preview = blob
        return previewId
      },
    },
  } as unknown as ActionCtx
  const request = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    async (
      _url: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const end = Math.min(bytes.length, ATTACHMENT_ANALYSIS_BYTES)
      expect(new Headers(init?.headers).get('range')).toBe(`bytes=0-${end - 1}`)
      return new Response(bytes.slice(0, end), {
        status: 206,
        headers: { 'content-range': `bytes 0-${end - 1}/${bytes.length}` },
      })
    },
    { preconnect: globalThis.fetch.preconnect },
  ))
  return {
    action,
    rows,
    getUrl,
    request,
    runMutation,
    getPreview: () => preview,
  }
}

afterEach(() => mock.restore())

test('rejects a caller without the reserved slot before accessing storage', async () => {
  const f = fixture(new Uint8Array(22))
  const input = {
    ...args,
    pendingSend: { ...args.pendingSend, occurrenceId: 'wrong' },
  }
  await expect(confirmUpload(f.action, input)).rejects.toThrow(
    'Unknown attachment occurrence',
  )
  f.rows('userSessions').length = 0
  await expect(confirmUpload(f.action, args)).rejects.toThrow()
  expect(f.getUrl).not.toHaveBeenCalled()
  expect(f.request).not.toHaveBeenCalled()
  expect(f.runMutation).not.toHaveBeenCalled()
})

test('persists byte-based analysis and reuses the result on a slot retry', async () => {
  const bytes = new Uint8Array(ATTACHMENT_ANALYSIS_BYTES + 300)
  bytes.set([0x50, 0x4b, 0x03, 0x04])
  const f = fixture(bytes)
  const confirmed = await confirmOldImage(f.action, {
    ...args,
    mediaType: 'image/png',
    previewStorageId: 'client-thumbnail' as Id<'_storage'>,
  })
  expect(confirmed.mediaType).toBe('application/octet-stream')
  expect(f.rows('attachmentFiles')[0]).toMatchObject({
    mediaType: confirmed.mediaType,
    byteLength: bytes.length,
    previewStorageId: undefined,
  })
  expect(await confirmUpload(f.action, args)).toEqual(confirmed)
  expect(f.request).toHaveBeenCalledTimes(1)
  expect(f.rows('attachmentFiles')).toHaveLength(1)
})

test('a failed storage range read leaves the same slot available to retry', async () => {
  const f = fixture(new Uint8Array(22))
  f.request.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(confirmUpload(f.action, args)).rejects.toThrow(
    'Could not read the uploaded file',
  )
  expect(f.runMutation).not.toHaveBeenCalled()
  await expect(confirmUpload(f.action, args)).resolves.toMatchObject({
    mediaType: 'application/octet-stream',
  })
})

test('confirms native SVG without storing a generated preview', async () => {
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
  const f = fixture(bytes)
  await expect(confirmUpload(f.action, { ...args, filename: 'cover.svg' }))
    .resolves.toMatchObject({ mediaType: 'image/svg+xml' })
  expect(f.request).toHaveBeenCalledTimes(1)
  expect(f.rows('attachmentFiles')[0]?.previewStorageId).toBeUndefined()
})

test('stores a resized preview even if it exceeds the image byte target', async () => {
  const image = await sharp({
    create: { width: 1400, height: 700, channels: 3, background: '#10a030' },
  }).png().toBuffer()
  const f = fixture(new Uint8Array(image))
  const previous = process.env.SIDECAR_SECRET
  process.env.SIDECAR_SECRET = 'fixture-thumbnail'
  f.request.mockImplementation(Object.assign(
    async (
      url: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      if (String(url).endsWith('/io/image/thumbnail')) {
        const input = JSON.parse(String(init?.body))
        expect(input.imageUrl).toBe(originalUrl)
        const { data, contentType } = await thumbnailImage(input)
        const padded = Buffer.concat([
          Buffer.from(data, 'base64'),
          Buffer.alloc(ATTACHMENT_IMAGE_TARGET_BYTES),
        ])
        return Response.json({ contentType, data: padded.toString('base64') })
      }
      const range = new Headers(init?.headers).get('range')
      return new Response(new Uint8Array(image), range
        ? {
          status: 206,
          headers: {
            'content-range': `bytes 0-${image.length - 1}/${image.length}`,
          },
        }
        : undefined)
    },
    { preconnect: globalThis.fetch.preconnect },
  ))
  try {
    const result = await confirmUpload(f.action, {
      ...args,
      filename: 'photo.bin',
    })
    expect(result).toMatchObject({
      mediaType: 'image/png',
      imageDimensions: { width: 1400, height: 700 },
    })
    const preview = f.getPreview()!
    expect(preview.size).toBeGreaterThan(ATTACHMENT_IMAGE_TARGET_BYTES)
    const modelImage = await attachmentProviderImage(f.action, {
      ...result,
      storageId: args.storageId,
      byteLength: image.length,
      previewStorageId: previewId,
      previewMediaType: preview.type,
      previewByteLength: preview.size,
    })
    expect(modelImage?.mediaType).toBe('image/webp')
    const dimensions = await sharp(Buffer.from(modelImage!.data, 'base64'))
      .metadata()
    expect([dimensions.width, dimensions.height]).toEqual([1000, 500])
  } finally {
    if (previous === undefined) delete process.env.SIDECAR_SECRET
    else process.env.SIDECAR_SECRET = previous
  }
})
