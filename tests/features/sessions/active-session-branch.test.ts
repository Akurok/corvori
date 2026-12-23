import type { Id } from '@cv/convex/_generated/dataModel'
import type { FolderView } from '@cv/convex/model/session/types'
import { expect, test } from 'bun:test'
import { mergeStreamingBatchResults } from '~/packages/client/src/hooks/chat/sidebar-streaming'
import { activeSessionAncestors, type ActiveSidebarSession, collectSurfacedByFolder, dismissFolderSurfaced, isSurfacedDismissed, projectActiveSessionDrop, pruneOpenedFolderDismissed, pruneOpenedFolderSurfaced, reconcileFolderDismissed, reconcileFolderSurfaced, type SidebarSessionState, surfacedActiveRow } from '~/packages/client/src/lib/chat/active-session-branch'
import type { SessionDrop } from '~/packages/client/src/lib/chat/session-drops'
import type { SessionTreeNode } from '~/packages/client/src/lib/chat/session-groups'

const folder = (
  id: string,
  ancestorIds: string[] = [],
  pinned = false,
): FolderView =>
  ({
    _id: id,
    name: id,
    parentId: ancestorIds.at(-1),
    ancestorIds,
    folderPath: [...ancestorIds, id].join(' / '),
    pinned,
  }) as unknown as FolderView

const active = (
  overrides: Partial<ActiveSidebarSession['item']>,
  folderTrail: ActiveSidebarSession['folderTrail'] = [],
): ActiveSidebarSession => ({
  item: {
    _id: 's1' as Id<'sessions'>,
    _creationTime: 0,
    participants: [],
    ...overrides,
  },
  folderTrail,
})

test('resolves visual ancestors for direct, nested, pinned, and hidden active sessions', () => {
  const nested = active({ folderId: 'n' }, [{ id: 'a' }, { id: 'n' }])
  expect(activeSessionAncestors(nested, [], false)).toEqual(['a', 'n'])

  // A pinned leaf folder lives directly under Pinned, not under its real parent.
  const pinnedChild = active({ folderId: 'n' }, [
    { id: 'a' },
    { id: 'n', pinned: true },
  ])
  expect(activeSessionAncestors(pinnedChild, [], false)).toEqual([
    'pinned',
    'n',
  ])

  // Live optimistic folder pin updates override the server trail immediately.
  expect(
    activeSessionAncestors(nested, [folder('a', [], true)], false),
  ).toEqual(['pinned', 'a', 'n'])

  // Pinned sessions always live directly under Pinned.
  expect(
    activeSessionAncestors(
      active({ folderId: 'n', pinned: true }, [{ id: 'a' }, { id: 'n' }]),
      [],
      false,
    ),
  ).toEqual(['pinned'])

  // Hidden sessions only surface when hidden chats are enabled.
  const hidden = active({ folderId: 'a', hidden: true }, [{ id: 'a' }])
  expect(activeSessionAncestors(hidden, [], false)).toEqual([])
  expect(activeSessionAncestors(hidden, [], true)).toEqual(['a'])
})

test('projects optimistic session drops and folder moves onto the active trail', () => {
  const folders = [folder('a'), folder('b'), folder('c', ['b'])]
  const initial = active({ folderId: 'a' }, [{ id: 'a' }])
  const drop: SessionDrop = {
    item: { ...initial.item, folderId: 'c', folderName: 'c', folderPath: 'b / c' },
    source: 'a',
    target: 'c',
    settled: false,
  }

  const moved = projectActiveSessionDrop(initial, [drop], folders)
  expect(moved?.folderTrail).toEqual([
    { id: 'b', pinned: undefined },
    { id: 'c', pinned: undefined },
  ])

  // Moving a loaded folder updates its active session ancestry optimistically.
  expect(
    activeSessionAncestors(
      active({ folderId: 'n' }, [{ id: 'a' }, { id: 'n' }]),
      [folder('b'), folder('n', ['b'])],
      false,
    ),
  ).toEqual(['b', 'n'])
})

test('surfaces the active session only under the visible collapsed ancestor', () => {
  const node: SessionTreeNode = {
    row: { kind: 'header', key: 'a', depth: 0, ancestorIds: [] },
    children: [],
    endingFolderIds: ['a'],
  }
  const ancestors = new Set(['a', 'n'])

  expect(surfacedActiveRow(node, false, true, 's1', ancestors)).toEqual({
    kind: 'session',
    key: 'a',
    id: 's1',
    depth: 0,
    ancestorIds: [],
    folderAncestorIds: undefined,
    last: true,
    endingFolderIds: ['a'],
  })
  expect(surfacedActiveRow(node, true, true, 's1', ancestors)).toBeNull()
  expect(surfacedActiveRow(node, false, false, 's1', ancestors)).toBeNull()
  expect(surfacedActiveRow(node, false, true, 's1', new Set(['b']))).toBeNull()
})

test('preserves known streaming sessions while re-keyed sidebar batches load', () => {
  const previous = new Set(['s1', 's2'])
  const loading = mergeStreamingBatchResults(
    [{ key: 's1,s3', sessionIds: ['s1', 's3'] }],
    { 's1,s3': undefined },
    previous,
  )
  expect([...loading]).toEqual(['s1'])

  const settled = mergeStreamingBatchResults(
    [{ key: 's1,s3', sessionIds: ['s1', 's3'] }],
    { 's1,s3': ['s3'] },
    loading,
  )
  expect([...settled]).toEqual(['s3'])
})

test('retains surfaced rows across session switches and prunes invalid or expanded entries', () => {
  const s1 = active({ _id: 's1' as Id<'sessions'>, folderId: 'a' }, [{ id: 'a' }])
  const s2 = active({ _id: 's2' as Id<'sessions'>, folderId: 'n' }, [
    { id: 'a' },
    { id: 'n' },
  ])
  const s3 = active({ _id: 's3' as Id<'sessions'>, folderId: 'b' }, [{ id: 'b' }])
  const nodes: SessionTreeNode[] = [
    {
      row: { kind: 'header', key: 'a', depth: 0, ancestorIds: [] },
      children: [],
      endingFolderIds: ['a'],
    },
    {
      row: { kind: 'header', key: 'b', depth: 0, ancestorIds: [] },
      children: [],
      endingFolderIds: ['b'],
    },
  ]
  const collapsed = { '*': true, a: true, b: false }
  const sessions = new Map<string, SidebarSessionState>([
    ['s1', s1],
    ['s2', s2],
    ['s3', s3],
  ])

  // Switching active session to folder b keeps folder a semi-collapsed with s1.
  const kept = collectSurfacedByFolder({
    nodes,
    collapsed,
    activeSessionId: 's3',
    activeAncestors: new Set(['b']),
    folderSurfaced: { a: 's1' },
    sidebarSessions: sessions,
    folders: [],
    showHidden: false,
  })
  expect(kept.surfaced.get('a')).toBe('s1')
  expect(kept.activeSurfaced.size).toBe(0)

  // Opening another active session inside folder a replaces its surfaced row.
  const replaced = collectSurfacedByFolder({
    nodes,
    collapsed,
    activeSessionId: 's2',
    activeAncestors: new Set(['a', 'n']),
    folderSurfaced: { a: 's1' },
    sidebarSessions: sessions,
    folders: [],
    showHidden: false,
  })
  expect(replaced.surfaced.get('a')).toBe('s2')
  expect(
    reconcileFolderSurfaced(
      { a: 's1' },
      replaced.activeSurfaced,
      sessions,
      new Set(),
      [],
      false,
    ),
  ).toEqual({ a: 's2' })

  // Deleted, hidden, or moved sessions are pruned once loaded; loading and pending drops are kept.
  const pruned = reconcileFolderSurfaced(
    { a: 's1', b: 'deleted', c: 'loading', d: 'moving', e: 'hidden' },
    new Map(),
    new Map<string, SidebarSessionState>([
      ['s1', s1],
      ['deleted', null],
      ['loading', undefined],
      [
        'moving',
        active({ _id: 'moving' as Id<'sessions'>, folderId: 'b' }, [{ id: 'b' }]),
      ],
      [
        'hidden',
        active({ _id: 'hidden' as Id<'sessions'>, folderId: 'e', hidden: true }, [{
          id: 'e',
        }]),
      ],
    ]),
    new Set(['moving']),
    [],
    false,
  )
  expect(pruned).toEqual({ a: 's1', c: 'loading', d: 'moving' })

  // Expanding a folder clears its remembered surfaced row while keeping collapsed ones.
  expect(
    pruneOpenedFolderSurfaced(
      { a: 's1', b: 's3' },
      { '*': true, a: false, b: true },
      [folder('a'), folder('b')],
    ),
  ).toEqual({ b: 's3' })
})

test('collapse-all dismissals suppress active surfacing until reopened or switched', () => {
  const folders = [folder('a'), folder('n', ['a']), folder('b')]
  const s2 = active({ _id: 's2' as Id<'sessions'>, folderId: 'n' }, [
    { id: 'a' },
    { id: 'n' },
  ])
  const nodes: SessionTreeNode[] = [
    {
      row: { kind: 'header', key: 'a', depth: 0, ancestorIds: [] },
      children: [
        {
          row: {
            kind: 'header',
            key: 'n',
            depth: 1,
            ancestorIds: ['a'],
            folderAncestorIds: ['a'],
          },
          children: [],
          endingFolderIds: ['n', 'a'],
        },
      ],
      endingFolderIds: ['n', 'a'],
    },
    {
      row: { kind: 'header', key: 'b', depth: 0, ancestorIds: [] },
      children: [],
      endingFolderIds: ['b'],
    },
  ]
  const sessions = new Map<string, SidebarSessionState>([['s2', s2]])

  // Per-folder collapse-all suppresses surfacing for both the folder and its descendants.
  const branchDismissed = dismissFolderSurfaced({}, folders[0], folders, 's2')
  expect(branchDismissed).toEqual({ a: 's2', 'branch:a': 's2' })
  expect(
    collectSurfacedByFolder({
      nodes,
      collapsed: { '*': false, a: true, 'branch:a': true },
      activeSessionId: 's2',
      activeAncestors: new Set(['a', 'n']),
      folderSurfaced: {},
      folderSurfacedDismissed: branchDismissed,
      sidebarSessions: sessions,
      folders,
      showHidden: false,
    }).surfaced.size,
  ).toBe(0)

  // Opening the parent clears its own dismissal while keeping collapsed descendants dismissed.
  const afterOpenParent = pruneOpenedFolderDismissed(
    branchDismissed,
    { '*': false, a: false, 'branch:a': true },
    folders,
  )
  expect(afterOpenParent).toEqual({ 'branch:a': 's2' })
  expect(isSurfacedDismissed(afterOpenParent, 'a', [], 's2')).toBe(false)
  expect(isSurfacedDismissed(afterOpenParent, 'n', ['a'], 's2')).toBe(true)

  // Top-level collapse-all suppresses all folders; opening one overrides only that folder.
  const allDismissed = dismissFolderSurfaced({}, undefined, folders, 's2')
  expect(allDismissed).toEqual({ '*': 's2' })
  const afterOpenB = pruneOpenedFolderDismissed(
    allDismissed,
    { '*': true, b: false },
    folders,
  )
  expect(afterOpenB).toEqual({ '*': 's2', b: false })
  expect(isSurfacedDismissed(afterOpenB, 'a', [], 's2')).toBe(true)
  expect(isSurfacedDismissed(afterOpenB, 'b', [], 's2')).toBe(false)

  // Switching to another session (or clearing the active session) clears dismissals.
  expect(reconcileFolderDismissed(afterOpenB, 's2')).toBeNull()
  expect(reconcileFolderDismissed(afterOpenB, 's3')).toEqual({})
  expect(reconcileFolderDismissed(afterOpenB, null)).toEqual({})
})
