import { authMutation, authQuery } from './functions'
import * as Settings from './model/settings'
import * as UserCategories from './model/userCategories'
import * as V from './validators/settings'
import { categoryEdit, categoryKind, itemEdit, pickerItem } from './validators/userCategories'

export const get = authQuery({
  args: {},
  handler: Settings.getOrDefault,
})

export const update = authMutation({
  args: { patch: V.settingsPatchArgsValidator },
  handler: Settings.update,
})

export const remove = authMutation({
  args: { key: V.settingsKeyValidator },
  handler: Settings.remove,
})

export const getUserCategories = authQuery({
  args: {},
  handler: UserCategories.list,
})

export const editUserCategory = authMutation({
  args: { kind: categoryKind, edit: categoryEdit },
  handler: UserCategories.editCategory,
})

export const editUserCategoryItem = authMutation({
  args: { item: pickerItem, edit: itemEdit },
  handler: UserCategories.editItem,
})
