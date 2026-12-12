import type { api } from '@cv/convex/_generated/api'
import type { FunctionReturnType } from 'convex/server'
export type Page = FunctionReturnType<typeof api.documents.list>[number]
export type Details = FunctionReturnType<typeof api.documents.get>
export type PageId = Page['_id']
export const pagePath = (id: PageId) => '/documents/' + id

export type View = 'All documents' | 'Shared with me' | 'Archive'
