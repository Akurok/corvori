import { type Infer, v } from 'convex/values'

export const changeBrowserAccess = v.object({
  sessionId: v.id('sessions'),
  userId: v.id('users'),
  access: v.union(v.literal('none'), v.literal('view'), v.literal('control')),
})
export type BrowserAccessChange = Infer<typeof changeBrowserAccess>
