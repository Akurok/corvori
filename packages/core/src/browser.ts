import { z } from 'zod'

export type BrowserAccess = 'none' | 'view' | 'control'
export const browserPath = '/_corvori/browser'

export function browserUrl(input: string) {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return
  }
  if (url.username || url.password) return
  if (['http:', 'https:'].includes(url.protocol)) return url
}

export function browserOrigin(input: unknown) {
  if (!input || typeof input !== 'object' || !('url' in input)) return
  if (typeof input.url === 'string') return browserUrl(input.url)?.origin
}

export function localTarget(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

/** Only session grants share loopback aliases. Keep actual navigation URLs intact. */
export function browserSite(origin: string) {
  const url = browserUrl(origin)
  if (!url || !localTarget(url)) return origin
  return url.protocol + '//localhost' + (url.port ? ':' + url.port : '')
}

export const localSiteDescription = 'Web browser access'
export const browserColorScheme = z.enum(['light', 'dark'])

export type BrowserColorScheme = z.infer<typeof browserColorScheme>

const url = z.string().max(4096).refine(value => !!browserUrl(value))
const coordinate = z.number().int().min(0).max(8192)
const dimension = z.number().int().min(100).max(4096)
const text = z.string().max(8192)

export const browserToolSchema = z.object({
  action: z.enum([
    'list',
    'open',
    'select',
    'close',
    'navigate',
    'inspect',
    'click',
    'type',
    'press',
    'scroll',
    'screenshot',
    'errors',
  ]),
  tabId: z.uuid().optional().describe(
    'Tab from list. Defaults to your selected tab.',
  ),
  url: url.optional().describe('Required for open or navigate. Include http or https.'),
  selector: z.string().max(512).optional().describe(
    'Current @reference from inspect or a unique CSS selector for click, type or inspect.',
  ),
  text: text.optional().describe('Text for type or key for press.'),
  delta: z.number().int().min(-5000).max(5000).optional(),
})
export type BrowserCommand = z.infer<typeof browserToolSchema>

export const pageInput = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['back', 'forward', 'reload']) }),
  z.object({ action: z.literal('navigate'), url }),
  z.object({ action: z.literal('click'), x: coordinate, y: coordinate }),
  z.object({
    action: z.literal('scroll'),
    x: coordinate,
    y: coordinate,
    dx: z.number(),
    dy: z.number(),
  }),
  z.object({ action: z.literal('type'), text }),
  z.object({ action: z.literal('press'), text: z.string().max(64) }),
])
export type PageInput = z.infer<typeof pageInput>

const tab = z.uuid()

export const viewerInput = z.union([
  pageInput,
  z.object({ action: z.literal('open'), url }),
  z.object({ action: z.literal('select'), tabId: tab.optional() }),
  z.object({ action: z.literal('mirror'), token: tab, enabled: z.boolean() }),
  z.object({ action: z.literal('resize'), width: dimension, height: dimension }),
  z.object({ action: z.literal('colorScheme'), colorScheme: browserColorScheme }),
  z.object({ action: z.literal('visibility'), visible: z.boolean() }),
  z.object({ action: z.literal('close'), tabId: tab }),
  z.object({
    action: z.literal('reorder'),
    tabId: tab,
    index: z.number().int().min(0),
  }),
  z.object({ action: z.enum(['allow', 'dismiss']), requestId: tab }),
  z.object({ action: z.literal('install') }),
])
export type ViewerInput = z.infer<typeof viewerInput>

export type BrowserTabInfo = {
  id: string
  url: string
  title: string
}

export type BrowserState = {
  tabs: BrowserTabInfo[]
  selected?: string
  native?: string
  revision: number
  pending?: { origin: string; id: string }
  url: string
  width: number
  height: number
  crashed?: boolean
  sleeping?: boolean
  setup?: boolean
  installing?: boolean
  error?: string
  navigationError?: string
}

export type BrowserObservation = {
  text: string
  image?: string
}

export type BrowserGrant = {
  sessionId: string
  userId: string
  access: Exclude<BrowserAccess, 'none'>
  admin: boolean
  sites?: string[]
}
