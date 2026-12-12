import { BookOpenIcon, FileTextIcon, ListChecksIcon } from '@/components/ui/icons'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { useMutation } from 'convex/react'
import { useLocation } from 'wouter'
import { type Page, type PageId, pagePath } from './types'

export function useCreatePage() {
  const [, navigate] = useLocation()
  const create = useMutation(api.documents.create)
  return async (parentId?: PageId) => {
    try {
      navigate(pagePath(await create({ title: 'Untitled', parentId })))
    } catch (error) {
      toastError(error, 'Could not create document')
    }
  }
}

export function PageIcon({ page, parent }: { page: Page; parent?: boolean }) {
  if (page.icon) return <span className='max-w-16 shrink-0 truncate'>{page.icon}</span>
  if (parent) return <BookOpenIcon />
  return /^\[[ x]\]/i.test(page.preview) ? <ListChecksIcon /> : <FileTextIcon />
}
