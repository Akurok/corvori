import { ORPHAN_OUTPUT_PRUNE_BATCH_SIZE, pruneOrphanedOutputs } from '@cv/convex/model/stream/lifecycleCleanup'
import { describe, expect, test } from 'bun:test'

type OutputRow = {
  _id: string
  _creationTime: number
  streamId: string
  messageId: string
  storageId: string
}

function makeCleanupCtx(options: {
  rows: OutputRow[]
  liveStreams?: Record<string, unknown>
  contentsByMessage?: Record<string, Array<{ parts: unknown[] }>>
}) {
  const { rows, liveStreams = {}, contentsByMessage = {} } = options
  const deletedRows: string[] = []
  const deletedBlobs: string[] = []
  const scheduled: Array<{ delay: number; args: Record<string, unknown> }> = []
  let streamGetCount = 0
  let contentQueryCount = 0

  const ctx = {
    db: {
      query: (table: string) => ({
        withIndex: (index: string, fn?: (q: unknown) => unknown) => {
          let messageId: string | undefined
          let ltTime: number | undefined
          const q = {
            eq: (_field: string, value: string) => {
              messageId = value
              return q
            },
            lt: (_field: string, value: number) => {
              ltTime = value
              return q
            },
          }
          fn?.(q)
          return {
            collect: async () => {
              if (table === 'messageContents' && messageId) {
                contentQueryCount += 1
                return contentsByMessage[messageId] ?? []
              }
              return []
            },
            paginate: async (opts: { cursor: string | null; numItems: number }) => {
              if (table !== 'offloadedOutputs' || index !== 'by_creation_time') {
                throw new Error(`Unexpected paginate on ${table}:${index}`)
              }
              const eligible = rows.filter(
                (row) => ltTime === undefined || row._creationTime < ltTime,
              )
              const start = Number(opts.cursor ?? 0)
              const end = Math.min(start + opts.numItems, eligible.length)
              return {
                page: eligible.slice(start, end),
                isDone: end >= eligible.length,
                continueCursor: String(end),
              }
            },
          }
        },
      }),
      get: async (id: string) => {
        streamGetCount += 1
        return liveStreams[id] ?? null
      },
      delete: async (id: string) => {
        deletedRows.push(id)
      },
    },
    storage: {
      delete: async (id: string) => {
        deletedBlobs.push(id)
      },
    },
    scheduler: {
      runAfter: async (
        delay: number,
        _fn: unknown,
        args: Record<string, unknown>,
      ) => {
        scheduled.push({ delay, args })
      },
    },
  } as never

  return {
    ctx,
    deletedRows,
    deletedBlobs,
    scheduled,
    counts: () => ({ streamGetCount, contentQueryCount }),
  }
}

describe('pruneOrphanedOutputs', () => {
  test('reclaims orphaned blobs and skips referenced or in-flight rows', async () => {
    const now = Date.now()
    const old = now - 48 * 60 * 60 * 1000
    const { ctx, deletedBlobs, deletedRows, scheduled, counts } = makeCleanupCtx({
      rows: [
        // old, stream gone, message lost the ref -> orphan: delete blob + row
        {
          _id: 'r1',
          _creationTime: old,
          streamId: 's_gone',
          messageId: 'm_noref',
          storageId: 'blob_orphan',
        },
        // old, stream gone, message still references it -> keep blob, drop row
        {
          _id: 'r2',
          _creationTime: old,
          streamId: 's_gone',
          messageId: 'm_hasref',
          storageId: 'blob_valid',
        },
        // recent -> excluded by by_creation_time index
        {
          _id: 'r3',
          _creationTime: now,
          streamId: 's_gone',
          messageId: 'm_noref',
          storageId: 'blob_recent',
        },
        // old but stream still running -> skipped (teardown will handle it)
        {
          _id: 'r4',
          _creationTime: old,
          streamId: 's_live',
          messageId: 'm_x',
          storageId: 'blob_live',
        },
      ],
      liveStreams: { s_live: { _id: 's_live' } },
      contentsByMessage: {
        m_noref: [{ parts: [{ type: 'text', text: 'hi' }] }],
        m_hasref: [{ parts: [{ type: 'tool-shell', outputRef: 'blob_valid' }] }],
      },
    })

    await pruneOrphanedOutputs(ctx)

    expect(deletedBlobs).toEqual(['blob_orphan'])
    expect(deletedRows.sort()).toEqual(['r1', 'r2'])
    expect(scheduled).toEqual([])
    // s_gone is checked once and cached for both r1 and r2; s_live is checked once.
    expect(counts().streamGetCount).toBe(2)
  })

  test('paginates large orphan sets, caches per-message reads, and schedules continuation', async () => {
    const old = Date.now() - 48 * 60 * 60 * 1000
    const total = ORPHAN_OUTPUT_PRUNE_BATCH_SIZE + 5
    const rows: OutputRow[] = Array.from({ length: total }, (_, index) => ({
      _id: `r_${index}`,
      _creationTime: old + index,
      streamId: 's_gone',
      messageId: 'm_shared',
      storageId: `blob_${index}`,
    }))
    const { ctx, deletedBlobs, deletedRows, scheduled, counts } = makeCleanupCtx({
      rows,
      contentsByMessage: { m_shared: [{ parts: [{ type: 'text', text: 'x' }] }] },
    })

    await pruneOrphanedOutputs(ctx)

    expect(deletedRows).toHaveLength(ORPHAN_OUTPUT_PRUNE_BATCH_SIZE)
    expect(deletedBlobs).toHaveLength(ORPHAN_OUTPUT_PRUNE_BATCH_SIZE)
    // Shared stream and message are each read only once across the entire 100-row batch.
    expect(counts()).toEqual({ streamGetCount: 1, contentQueryCount: 1 })
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0]!.args.cursor).toBe(String(ORPHAN_OUTPUT_PRUNE_BATCH_SIZE))

    // Running the continuation finishes the remaining 5 rows without scheduling again.
    await pruneOrphanedOutputs(ctx, scheduled[0]!.args)
    expect(deletedRows).toHaveLength(total)
    expect(scheduled).toHaveLength(1)
  })
})
