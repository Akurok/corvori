import { convexSiteUrl, getConvexToken } from '@/hooks/http'
import { useEffect, useState } from 'react'
import type { PageId } from './types'

export function useMedia(page: PageId | undefined, source: string) {
  const [asset, set] = useState<{ page: PageId; source: string; url: string }>()
  useEffect(() => {
    if (!page || !source.startsWith('asset:')) return
    const controller = new AbortController()
    let url: string | undefined
    async function fetchMedia(id: PageId) {
      const token = await getConvexToken()
      if (!token) return
      const query = new URLSearchParams({ page: id, key: source.slice(6) })
      const response = await fetch(convexSiteUrl() + '/io/document?' + query, {
        headers: { Authorization: 'Bearer ' + token },
        signal: controller.signal,
      })
      if (!response.ok) return
      const blob = await response.blob()
      if (controller.signal.aborted) return
      const media = /^(image|audio|video)\//i.test(blob.type)
      url = URL.createObjectURL(
        media ? blob : new Blob([blob], { type: 'application/octet-stream' }),
      )
      set({ page: id, source, url })
    }
    void fetchMedia(page).catch(() => undefined)
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [source, page])
  if (/^https?:\/\//i.test(source)) return source
  if (asset && asset.page === page && asset.source === source) return asset.url
}
