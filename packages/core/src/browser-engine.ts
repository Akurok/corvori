import { z } from 'zod'
import { browserColorScheme, type BrowserObservation, browserSite, browserToolSchema, browserUrl, localTarget, pageInput } from './browser'

export const browserHostPath = '/_corvori/native-browser'

export const placement = z.object({
  token: z.uuid(),
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
})
export type Placement = z.infer<typeof placement>

const nativeSize = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})

const policy = z.object({
  sites: z.array(z.string()),
  once: z.string().optional()
})
export type AccessPolicy = z.infer<typeof policy>

export const engineCommand = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    profile: z.string(),
    port: z.number().int().positive(),
    size: nativeSize,
    colorScheme: browserColorScheme.optional(),
  }),
  z.object({
    kind: z.literal('grant'),
    token: z.uuid(),
    visible: z.boolean(),
  }),
  z.object({ kind: z.literal('policy'), policy }),
  z.object({ kind: z.literal('viewer'), documentId: z.number(), input: pageInput }),
  z.object({
    kind: z.literal('agent'),
    documentId: z.number(),
    actor: z.string(),
    input: browserToolSchema,
  }),
  z.object({ kind: z.literal('cast'), enabled: z.boolean() }),
  z.object({ kind: z.literal('colorScheme'), colorScheme: browserColorScheme }),
  nativeSize.extend({ kind: z.literal('resize') }),
  z.object({ kind: z.literal('still'), x: z.number(), y: z.number(), scale: z.number() }),
  z.object({ kind: z.literal('clear'), profile: z.string() }),
  z.object({ kind: z.literal('destroy') }),
])
export type EngineCommand = z.infer<typeof engineCommand>

export const engineRequest = z.object({
  id: z.uuid(),
  key: z.uuid(),
  command: engineCommand,
})

export const engineEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('frame'),
    data: z.string(),
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
  }),
  nativeSize.extend({ kind: z.literal('viewport') }),
  z.object({ kind: z.literal('document'), documentId: z.number(), url: z.string() }),
  z.object({ kind: z.literal('title'), title: z.string() }),
  z.object({ kind: z.literal('blocked'), url: z.string() }),
  z.object({ kind: z.literal('failure'), url: z.string(), message: z.string() }),
  z.object({ kind: z.literal('crash') }),
])
export type EngineEvent = z.infer<typeof engineEvent>

export type Emit = (event: EngineEvent) => void

export type Run = (
  command: EngineCommand,
) => Promise<BrowserObservation | undefined | void>

export const engineResponse = z.union([
  z.object({ key: z.string(), event: engineEvent }),
  z.object({
    id: z.string(),
    error: z.boolean(),
    value: z.object({ text: z.string(), image: z.string().optional() }).optional(),
  }),
])

/** Authorize a human's explicit destination without granting agent access. */
export class NavigationPolicy {
  access: AccessPolicy = { sites: [] }
  target?: URL
  current?: URL

  allow(raw: string) {
    const url = browserUrl(raw)
    if (!url) return false
    const site = browserSite(url.origin)
    const { once, sites } = this.access
    const source = this.target ?? this.current
    if (!source || localTarget(url) !== localTarget(source)) return false
    if (localTarget(url) && site !== browserSite(source.origin)) return false
    return url.origin === source?.origin || url.origin === once || sites.includes(site)
  }

  documentId = 0

  assertCurrent(command: EngineCommand) {
    if ('documentId' in command && command.documentId !== this.documentId) {
      throw new Error('Document changed')
    }
  }

  commit(raw: string) {
    this.documentId++
    this.target = undefined
    this.current = browserUrl(raw)
    if (this.current?.origin !== this.access.once) this.access.once = undefined
  }
}
