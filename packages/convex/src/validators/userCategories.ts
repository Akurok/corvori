import { type Infer, v } from 'convex/values'

export const categoryKind = v.union(v.literal('agent'), v.literal('model'))

const category = v.object({ id: v.string(), name: v.string() })

const itemPreferences = v.object({
  ref: v.string(),
  categoryId: v.optional(v.string()),
  pinnedAt: v.optional(v.number()),
})

const organization = v.object({
  categories: v.array(category),
  items: v.array(itemPreferences),
})

export const userCategoriesSchema = v.object({
  ownerId: v.id('users'),
  agent: organization,
  model: organization,
})

export const categoryEdit = v.union(
  v.object({ action: v.literal('create'), name: v.string() }),
  v.object({ action: v.literal('rename'), id: v.string(), name: v.string() }),
  v.object({ action: v.literal('remove'), id: v.string() }),
)

export const pickerItem = v.union(
  v.object({
    kind: v.literal('agent'),
    ref: v.id('agents'),
    sessionId: v.optional(v.id('sessions')),
  }),
  v.object({ kind: v.literal('model'), ref: v.string() }),
)

export const itemCategoryEdit = v.union(
  v.object({ action: v.literal('createCategory'), name: v.string() }),
  v.object({
    action: v.literal('assign'),
    categoryId: v.union(v.string(), v.null()),
  }),
)

export const itemEdit = v.union(
  v.object({ action: v.literal('pin'), pinned: v.boolean() }),
  ...itemCategoryEdit.members,
)

export type CategoryKind = Infer<typeof categoryKind>
export type CategoryEdit = Infer<typeof categoryEdit>
export type PickerItem = Infer<typeof pickerItem>
export type ItemEdit = Infer<typeof itemEdit>
export type ItemCategoryEdit = Infer<typeof itemCategoryEdit>
export type PickerOrganization = Infer<typeof organization>
export type PickerItemPreferences = Infer<typeof itemPreferences>
