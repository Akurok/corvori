import { EXEC_LIMITS } from '@cv/core/workspace/exec'
import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { advanceCell, cancelCell, cellResult, startCell } from './operations'

const bootId = randomUUID()
const ref = z.object({ id: z.string().min(1).max(512), bootId: z.string() })
const start = ref.extend({
  code: z.string().max(EXEC_LIMITS.source),
})
const result = ref.extend({ sequence: z.number().int().positive().optional() })
const advance = ref.extend({
  replies: z.array(z.object({
    sequence: z.number().int().positive(),
    value: z.unknown().optional(),
    resultJson: z.string().max(EXEC_LIMITS.savedResult).optional(),
    error: z.string().optional(),
  })).max(EXEC_LIMITS.calls),
  parked: z.boolean().optional(),
})

export const execRoutes = new Hono()
  .post('/instance', c => c.json({ bootId }))
  .post('/start', async c => {
    const req = start.parse(await c.req.json())
    return c.json(
      req.bootId === bootId ? await startCell(req.id, req) : { state: 'lost' },
    )
  })
  .post('/advance', async c => {
    const req = advance.parse(await c.req.json())
    return c.json(
      req.bootId === bootId
        ? await advanceCell(req.id, req.replies, !!req.parked)
        : { state: 'lost' },
    )
  })
  .post('/cancel', async c => {
    const req = ref.parse(await c.req.json())
    if (req.bootId === bootId) await cancelCell(req.id)
    return c.json({ ok: true })
  })
  .post('/result', async c => {
    const req = result.parse(await c.req.json())
    const json = req.bootId === bootId ? cellResult(req.id, req.sequence) : undefined
    if (json === undefined) return c.notFound()
    return c.body(json, 200, { 'Content-Type': 'application/json' })
  })
