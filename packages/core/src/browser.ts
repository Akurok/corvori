import { z } from 'zod'

export type BrowserAccess = 'none' | 'view' | 'control'
export const browserPath = '/_corvori/browser'
export const viewports = {
  Desktop: [1280, 800],
  Tablet: [768, 1024],
  Mobile: [390, 844],
} as const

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

export const localSiteDescription =
  'Same protocol and port on localhost, 127.0.0.1 and [::1].'

const url = z.string().max(4096).refine(value => !!browserUrl(value))
const coordinate = z.number().int().min(0).max(2560)
const text = z.string().max(8192)

export const browserToolSchema = z.object({
  action: z.enum([
    'navigate',
    'inspect',
    'click',
    'type',
    'press',
    'scroll',
    'screenshot',
    'errors',
  ]),
  url: url.optional().describe('Required for navigate. Include http or https.'),
  selector: z.string().max(512).optional().describe(
    'Current @reference from inspect or a unique CSS selector for click, type or inspect.',
  ),
  text: text.optional().describe('Text for type or key for press.'),
  delta: z.number().int().min(-5000).max(5000).optional(),
})
export type BrowserCommand = z.infer<typeof browserToolSchema>

export const viewerInput = z.discriminatedUnion('action', [
  z.object({
    action: z.enum(['take', 'release', 'close', 'back', 'forward', 'reload', 'install']),
  }),
  z.object({ action: z.literal('navigate'), url }),
  z.object({
    action: z.literal('resize'),
    width: coordinate.min(240),
    height: coordinate.min(240),
  }),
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
export type ViewerInput = z.infer<typeof viewerInput>

export type BrowserState = {
  url: string
  width: number
  height: number
  controller: 'agent' | 'you' | 'member' | 'paused'
  crashed?: boolean
  setup?: boolean
  installing?: boolean
  error?: string
  navigationError?: string
}
export type BrowserObservation = { text: string; image?: string }
export type BrowserGrant = {
  sessionId: string
  userId: string
  access: Exclude<BrowserAccess, 'none'>
  admin: boolean
}
