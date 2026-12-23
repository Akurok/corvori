import { api } from '@cv/convex/_generated/api'
import type { ResolvedSettings } from '@cv/convex/model/defaults'
import type { SettingsPatch } from '@cv/convex/validators/settings'
import { useQuery } from 'convex-helpers/react/cache/hooks'
import type { OptimisticLocalStore } from 'convex/browser'
import { useMutation } from 'convex/react'

export function useSettings(): ResolvedSettings | undefined {
  return useQuery(api.settings.get, {})
}

// TODO debounce the actual db write
export function useSettingsUpdate() {
  return useMutation(api.settings.update).withOptimisticUpdate(
    (store, { patch }) => optimisticallyPatchSettings(store, patch),
  )
}

export function optimisticallyPatchSettings(
  store: OptimisticLocalStore,
  { theme, ...patch }: SettingsPatch,
) {
  const current = store.getQuery(api.settings.get, {})
  if (current === undefined) return

  store.setQuery(api.settings.get, {}, {
    ...current,
    ...patch,
    ...(theme !== undefined && { theme: theme ?? undefined }),
  })
}
