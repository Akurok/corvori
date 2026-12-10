import { modelReference, parseModelReference } from '@cv/core/model-reference'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { error } from '../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../functions'
import { generateId } from '../lib/utils'
import type { CategoryEdit, CategoryKind, ItemCategoryEdit, ItemEdit, PickerItem, PickerItemPreferences, PickerOrganization } from '../validators/userCategories'
import { listProviders } from './provider/connections'
import { findLink } from './session/agents'
import { getMember } from './session/memberships'

const emptyOrganization: PickerOrganization = { categories: [], items: [] }

function read(ctx: QueryCtx, ownerId: Id<'users'>) {
  return ctx.db.query('userCategories')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', ownerId))
    .unique()
}

export async function list(ctx: AuthQueryCtx) {
  const doc = await read(ctx, ctx.userId)
  return {
    agent: doc?.agent ?? emptyOrganization,
    model: doc?.model ?? emptyOrganization,
  }
}

async function save(
  ctx: AuthMutationCtx,
  doc: Doc<'userCategories'> | null,
  kind: CategoryKind,
  organization: PickerOrganization,
) {
  if (doc) {
    await ctx.db.patch(doc._id, { [kind]: organization })
    return
  }
  await ctx.db.insert('userCategories', {
    ownerId: ctx.userId,
    agent: emptyOrganization,
    model: emptyOrganization,
    [kind]: organization,
  })
}

async function requireVisible(ctx: AuthMutationCtx, item: PickerItem) {
  if (item.kind === 'model') {
    const { connectionId } = parseModelReference(item.ref)
    const id = connectionId && ctx.db.normalizeId('modelProviders', connectionId)
    const provider = id ? await ctx.db.get(id) : null
    const found = provider?.ownerId === ctx.userId && provider.models.some(
      (model) => modelReference(provider._id, model.id.trim()) === item.ref,
    )
    if (!found) error('Model not found', 404)
    return
  }

  const agent = await ctx.db.get(item.ref)
  if (agent?.ownerId === ctx.userId) return
  if (agent && item.sessionId && await getMember(ctx, item.sessionId, ctx.userId)) {
    const link = await findLink(ctx, { sessionId: item.sessionId, agentId: item.ref })
    if (link) return
  }
  error('Agent not found', 404)
}

function validateName(
  categories: PickerOrganization['categories'],
  edit: Exclude<CategoryEdit, { action: 'remove' }>,
) {
  const name = edit.name.trim()
  const key = categoryNameKey(name)
  if (!name || name.length > 64) error('Enter a category name up to 64 characters', 400)
  if (key === 'pinned' || key === 'uncategorized') {
    error('That category name is reserved', 400)
  }
  if (
    categories.some((category) =>
      category.id !== ('id' in edit ? edit.id : null)
      && categoryNameKey(category.name) === key
    )
  ) error('A category with that name already exists', 409)
  return name
}

function categoryNameKey(name: string) {
  return name.trim().toLowerCase()
}

function keepPreference(item: PickerItemPreferences) {
  return item.categoryId !== undefined || item.pinnedAt !== undefined
}

function newCategory(categories: PickerOrganization['categories'], name: string) {
  return { id: generateId(), name: validateName(categories, { action: 'create', name }) }
}

async function currentItems(
  ctx: AuthMutationCtx,
  kind: CategoryKind,
  items: PickerItemPreferences[],
) {
  if (!items.length) return items
  if (kind === 'model') {
    const providers = await listProviders(ctx, ctx.userId)
    const refs = new Set(
      providers.flatMap((provider) =>
        provider.models.map((model) => modelReference(provider._id, model.id.trim()))
      ),
    )
    return items.filter((item) => refs.has(item.ref))
  }

  const existing = await Promise.all(items.map((item) => {
    const id = ctx.db.normalizeId('agents', item.ref)
    return id ? ctx.db.get(id) : null
  }))
  return items.filter((_item, index) => existing[index] !== null)
}

type CategoryArgs = { kind: CategoryKind; edit: CategoryEdit }

export async function editCategory(ctx: AuthMutationCtx, { kind, edit }: CategoryArgs) {
  const doc = await read(ctx, ctx.userId)
  const organization = doc?.[kind] ?? emptyOrganization
  const items = await currentItems(ctx, kind, organization.items)
  if (
    edit.action !== 'create'
    && !organization.categories.some((category) => category.id === edit.id)
  ) {
    error('Category not found', 404)
  }

  if (edit.action === 'remove') {
    const categories = organization.categories.filter((category) =>
      category.id !== edit.id
    )
    const remaining = items.map((item) =>
      item.categoryId === edit.id ? { ...item, categoryId: undefined } : item
    ).filter(keepPreference)
    await save(ctx, doc, kind, { categories, items: remaining })
    return
  }

  const { categories: existing } = organization
  if (edit.action === 'create') {
    await save(ctx, doc, kind, {
      categories: [...existing, newCategory(existing, edit.name)],
      items,
    })
    return
  }

  const name = validateName(existing, edit)
  const categories = existing.map((category) =>
    category.id === edit.id ? { ...category, name } : category
  )
  await save(ctx, doc, kind, { categories, items })
}

type ItemArgs = { item: PickerItem; edit: ItemEdit }

export function editItem(ctx: AuthMutationCtx, args: ItemArgs) {
  return saveItem(ctx, args, false)
}

/** Reuses a category if another draft or an earlier save already created it. */
export function saveItemCategory(
  ctx: AuthMutationCtx,
  item: PickerItem,
  edit: ItemCategoryEdit,
) {
  return saveItem(ctx, { item, edit }, true)
}

async function saveItem(
  ctx: AuthMutationCtx,
  { item, edit }: ItemArgs,
  reuseCategory: boolean,
) {
  await requireVisible(ctx, item)
  const doc = await read(ctx, ctx.userId)
  const { categories, items } = doc?.[item.kind] ?? emptyOrganization
  const existing = reuseCategory && edit.action === 'createCategory'
    ? categories.find(({ name }) => categoryNameKey(name) === categoryNameKey(edit.name))
    : undefined
  const categoryId = edit.action === 'assign' ? edit.categoryId : existing?.id ?? null
  if (categoryId !== null && !categories.some((category) => category.id === categoryId)) {
    error('Category not found', 404)
  }
  const created = edit.action === 'createCategory' && !existing
    ? newCategory(categories, edit.name)
    : undefined

  const entries = await currentItems(ctx, item.kind, items)
  const previous = entries.find((entry) => entry.ref === item.ref)
  const next = { ...previous, ref: item.ref }
  if (edit.action === 'pin') {
    next.pinnedAt = edit.pinned ? previous?.pinnedAt ?? Date.now() : undefined
  } else {
    next.categoryId = created?.id ?? categoryId ?? undefined
  }

  const updated = entries.filter((entry) => entry.ref !== item.ref)
  if (keepPreference(next)) updated.push(next)
  if (!doc && !updated.length) return
  await save(ctx, doc, item.kind, {
    categories: created ? [...categories, created] : categories,
    items: updated,
  })
}

/** Retargets private model preferences during an explicit provider model rename. */
export async function renameModels(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  renames: ReadonlyMap<string, string>,
) {
  if (!renames.size) return
  const doc = await read(ctx, ownerId)
  if (!doc) return
  const items = new Map<string, PickerItemPreferences>()
  for (const item of doc.model.items) {
    if (!renames.has(item.ref)) items.set(item.ref, item)
  }
  for (const item of doc.model.items) {
    const ref = renames.get(item.ref)
    if (ref) items.set(ref, { ...items.get(ref), ...item, ref })
  }
  await ctx.db.patch(doc._id, { model: { ...doc.model, items: [...items.values()] } })
}
