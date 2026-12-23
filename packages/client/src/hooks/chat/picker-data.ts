import { useCachedQuery } from '@/hooks/convex-cache'
import { api } from '@cv/convex/_generated/api'

import { useOwnedAgents } from './agent'
import { useModels } from './models'
import { useSettings } from './settings'

export function usePickerOrganization() {
  return useCachedQuery(api.settings.getUserCategories, {})
}

/** Keeps the picker's account-wide queries subscribed before a composer opens. */
export function ComposerPickerPreload() {
  useOwnedAgents()
  useModels()
  useSettings()
  usePickerOrganization()
  return null
}
