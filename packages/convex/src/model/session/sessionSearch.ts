import { matchesSessionSearch, type SessionSearchClause } from '@cv/core/session-search/filters'

import type { Doc, Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import type { ListSessionsArgs } from '../../validators/sessions'
import { readFolderTrail } from './folderTree'
import type { SessionListItem } from './types'

export type FolderTrailReader = (
  id: Id<'sessionFolders'>,
) => Promise<Doc<'sessionFolders'>[] | null>

/** Selects title relevance, global activity, or the normal folder listing. */
export function sessionListQuery(
  ctx: AuthQueryCtx,
  args: ListSessionsArgs,
  text: string,
) {
  const rows = ctx.db.query('userSessions')
  if (text) {
    return rows.withSearchIndex('search_title', (q) => {
      const base = q
        .search('title', text)
        .eq('userId', ctx.userId)
        .eq('hidden', undefined)
      return args.showHidden ? base : base.eq('userHidden', undefined)
    })
  }
  if (args.groupKey === 'recents' || args.search?.trim()) {
    if (args.showHidden) {
      return rows
        .withIndex('by_userId_hidden_lastMessageAt',
          (q) => q.eq('userId', ctx.userId).eq('hidden', undefined))
        .order('desc')
    }
    return rows
      .withIndex('by_userId_hidden_userHidden_lastMessageAt', (q) =>
        q
          .eq('userId', ctx.userId)
          .eq('hidden', undefined)
          .eq('userHidden', undefined))
      .order('desc')
  }
  const groupKey = args.groupKey ?? 'ungrouped'
  if (args.showHidden) {
    return rows
      .withIndex('by_user_group_activity', (q) =>
        q
          .eq('userId', ctx.userId)
          .eq('hidden', undefined)
          .eq('groupKey', groupKey))
      .order('desc')
  }
  return rows
    .withIndex('by_user_group_userHidden_activity', (q) =>
      q
        .eq('userId', ctx.userId)
        .eq('hidden', undefined)
        .eq('groupKey', groupKey)
        .eq('userHidden', undefined))
    .order('desc')
}

/** Resolves personal folder ancestry once per query, without storing search data. */
export async function sessionSearchMatcher(
  ctx: AuthQueryCtx,
  clauses: SessionSearchClause[],
  readTrail?: FolderTrailReader,
) {
  const needsFolders = clauses.some((clause) => clause.key === 'folder')
  const namesByFolder = new Map<string, Promise<string[]>>()

  async function folderNames(id?: Id<'sessionFolders'>) {
    if (!needsFolders || !id) return []
    let names = namesByFolder.get(id)
    if (!names) {
      const trailPromise = readTrail
        ? readTrail(id)
        : readFolderTrail(ctx, id, ctx.userId)
      names = trailPromise.then((trail) => (trail ?? []).map((folder) => folder.name))
      namesByFolder.set(id, names)
    }
    return names
  }

  return async (item: SessionListItem) =>
    matchesSessionSearch(clauses, {
      folderNames: await folderNames(
        item.folderId as Id<'sessionFolders'> | undefined,
      ),
      participants: item.participants,
    })
}
