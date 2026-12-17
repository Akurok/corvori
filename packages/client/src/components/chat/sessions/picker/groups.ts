import type { Id } from '@cv/convex/_generated/dataModel'
import type { PickerItem, PickerItemPreferences, PickerOrganization } from '@cv/convex/validators/userCategories'

export type PickerEntry = {
  identity: PickerItem
  label: string
  provider?: { id: string; label: string }
  avatarId?: Id<'avatars'>
  unavailable?: boolean
  searchId?: string
}

type OrganizedEntry = {
  entry: PickerEntry
  preference?: PickerItemPreferences
  subtitle?: string
}

export type PickerGroup = {
  id: string
  label: string
  entries: OrganizedEntry[]
  categoryId?: string
  pinned?: boolean
}

export function pickerGroups(
  entries: PickerEntry[],
  organization: PickerOrganization | undefined,
  grouping: 'custom' | 'provider',
  query: string,
): PickerGroup[] {
  const categories = organization?.categories ?? []
  const items = new Map(organization?.items.map((item) => [item.ref, item]))
  const categoryNames = new Map(categories.map(({ id, name }) => [id, name]))
  const groups = new Map<string, PickerGroup>()
  const pinned: PickerGroup = { id: 'pinned', label: 'Pinned', entries: [], pinned: true }
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)

  if (grouping === 'custom' && !words.length) {
    for (const { id, name } of categories) {
      groups.set(id, { id, label: name, categoryId: id, entries: [] })
    }
  }

  for (const entry of entries) {
    const preference = items.get(entry.identity.ref)
    const categoryId = preference?.categoryId
    const categoryName = categoryId ? categoryNames.get(categoryId) : undefined
    const text = [entry.label, entry.searchId, entry.provider?.label, categoryName]
      .join(' ').toLowerCase()
    if (words.some((word) => !text.includes(word))) continue

    if (preference?.pinnedAt !== undefined) {
      pinned.entries.push({ entry, preference, subtitle: entry.provider?.label })
      continue
    }

    const provider = grouping === 'provider' ? entry.provider : undefined
    const category = grouping === 'custom' && categoryName && categoryId
      ? { id: categoryId, label: categoryName, categoryId }
      : undefined
    const heading = provider ?? category
      ?? { id: 'uncategorized', label: 'Uncategorized' }
    const group = groups.get(heading.id) ?? { ...heading, entries: [] }
    const subtitle = grouping === 'provider' ? categoryName : entry.provider?.label
    group.entries.push({ entry, preference, subtitle })
    groups.set(heading.id, group)
  }

  pinned.entries.sort((a, b) =>
    (b.preference?.pinnedAt ?? 0) - (a.preference?.pinnedAt ?? 0)
  )
  const visibleGroups = [...groups.values()].filter((group) => group.entries.length > 0)
  return pinned.entries.length ? [pinned, ...visibleGroups] : visibleGroups
}
