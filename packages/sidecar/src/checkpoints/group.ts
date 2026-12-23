import type { FolderWorkspace } from '@cv/core/types/workspace'
import { selectFileWorkspace } from '@cv/core/workspace/personal'
import path from 'node:path'

import { dataRoot } from '../agent-files/storage'
import { isOutside } from '../mcp/workspace/access'
import { requireWorkspace } from '../mcp/workspace/resolve-workspace'
import { ensureSessionDirectory, sessionDirectory } from '../session-files/storage'
import { type CheckpointScope, contains, pathScopes } from './scope'
import type { CheckpointStorage } from './storage'
import type { BeginCapture, CaptureGroup, Checkpoint, RestoreJournal, Snapshot } from './types'

export function captureScopes(group: Pick<CaptureGroup, 'roots' | 'scopes'>) {
  return group.scopes ?? pathScopes(group.roots)
}

/** Project scans leave personal storage to its own checkpoint scopes. */
export function projectScopes(roots: string[], home?: string) {
  const managed: string[] = []
  if (process.env.CHAT_SIDECAR_DATA_DIR) {
    const data = dataRoot()
    managed.push(path.join(data, 'agents'), path.join(data, 'sessions'))
  }
  return roots.map((root): CheckpointScope => {
    const excludes = managed.filter((target) =>
      target !== root && !isOutside(root, target)
    )
    if (home && (!isOutside(root, home) || !isOutside(home, root))) {
      excludes.push(home)
    }
    return { path: root, excludes: [...new Set(excludes)].sort() }
  }).filter((scope) => contains(scope, scope.path))
}

/** Resolves the roots a turn owns before it starts running tools. */
export async function initialCaptureScopes(input: BeginCapture) {
  const { sessionId, workspace } = input
  const project = workspace.agentOnly || workspace.sessionOnly
    ? []
    : (await requireWorkspace(sessionId, workspace.workspaceId, {
      ...workspace,
      agentHome: undefined,
    })).roots
  const scopes = projectScopes(project, workspace.agentHome?.path)
  if (workspace.sessionFiles) {
    scopes.push({ path: await ensureSessionDirectory(sessionId) })
  }
  return scopes
}

export async function workspaceRoots(
  sessionId: string,
  context: FolderWorkspace,
) {
  const selected = context.agentOnly
    ? selectFileWorkspace(context, 'agent://')
    : context
  const workspace = await requireWorkspace(
    sessionId,
    selected.workspaceId,
    selected,
  )

  if (context.agentHome && !context.agentOnly) {
    const personal = selectFileWorkspace(context, 'agent://')
    const home = await requireWorkspace(
      sessionId,
      personal.workspaceId,
      personal,
    )
    workspace.roots.push(...home.roots)
  }
  if (context.sessionFiles) {
    workspace.roots.push(await ensureSessionDirectory(sessionId))
  }

  return [...new Set(workspace.roots)]
}

export function capturedByDirectory(group: CaptureGroup, target: string) {
  return captureScopes(group).some((scope) => {
    if (group.explicit.includes(scope.path) || !contains(scope, target)) {
      return false
    }
    return !group.excluded.some((entry) =>
      contains(scope, entry) && !isOutside(entry, target)
    )
  })
}

/** Keeps the original before-state when an added source overlaps a prior root. */
export function mergeBaseline(group: CaptureGroup, files: Snapshot) {
  const explicit = new Set(group.explicit)
  const scopes = captureScopes(group).filter(
    (scope) => !explicit.has(scope.path),
  )
  if (!scopes.length) {
    for (const [target, state] of Object.entries(files)) {
      if (!group.baseline[target] && !explicit.has(target)) {
        group.baseline[target] = state
      }
    }
    return
  }

  const excludedByScope = scopes.map((scope) =>
    group.excluded.filter((entry) => contains(scope, entry))
  )
  for (const [target, state] of Object.entries(files)) {
    if (group.baseline[target] || explicit.has(target)) continue
    const covered = scopes.some(
      (scope, index) =>
        contains(scope, target)
        && !excludedByScope[index]!.some((entry) => !isOutside(entry, target)),
    )
    if (!covered) group.baseline[target] = state
  }
}

/** Shallow-clones mutable group containers without copying immutable FileState entries. */
export function cloneGroup(group: CaptureGroup): CaptureGroup {
  return {
    ...group,
    roots: [...group.roots],
    scopes: group.scopes?.map((scope) => ({
      path: scope.path,
      ...(scope.excludes && { excludes: [...scope.excludes] }),
    })),
    participants: group.participants.map((participant) => ({ ...participant })),
    baseline: { ...group.baseline },
    explicit: [...group.explicit],
    excluded: [...group.excluded],
    ...(group.unavailable && { unavailable: [...group.unavailable] }),
    issues: [...group.issues],
    ...(group.shellPids && { shellPids: [...group.shellPids] }),
  }
}

export function createGroup(input: BeginCapture): CaptureGroup {
  return {
    version: 1,
    id: input.groupId,
    sessionId: input.sessionId,
    roots: [],
    scopes: [],
    participants: [],
    baseline: {},
    explicit: [],
    excluded: [],
    issues: [],
    sealed: input.root === false,
    released: false,
  }
}

export function enrollParticipant(group: CaptureGroup, input: BeginCapture) {
  const participant = group.participants.find(
    (item) => item.id === input.participantId,
  )
  if (participant) {
    participant.workspace = input.workspace
  } else {
    group.participants.push({
      id: input.participantId,
      sessionId: input.sessionId,
      workspace: input.workspace,
      finished: false,
    })
  }
}

export function displayFile(group: CaptureGroup, target: string) {
  for (const participant of group.participants) {
    if (participant.workspace.sessionFiles) {
      const root = sessionDirectory(participant.sessionId)
      if (!isOutside(root, target)) {
        return `session://${path.relative(root, target).split(path.sep).join('/')}`
      }
    }
    const home = participant.workspace.agentHome
    if (home && !isOutside(home.path, target)) {
      return `agent://${path.relative(home.path, target).split(path.sep).join('/')}`
    }
  }
  const root = group.participants[0]?.workspace.path
  return root && !isOutside(root, target)
    ? path.relative(root, target).split(path.sep).join('/')
    : target
}

/** Removes only blobs that no checkpoint, live capture, or recovery journal references. */
export async function collectBlobs(
  storage: CheckpointStorage,
  groups: Iterable<CaptureGroup>,
  checkpoints?: readonly Checkpoint[],
) {
  const referenced = new Set<string>()
  const activeCheckpoints = checkpoints
    ?? (await storage.records<Checkpoint>('checkpoints'))
  for (const checkpoint of activeCheckpoints) {
    for (const file of checkpoint.files) {
      if (file.before) referenced.add(file.before.hash)
      if (file.after) referenced.add(file.after.hash)
    }
  }
  for (const group of groups) {
    for (const file of Object.values(group.baseline)) referenced.add(file.hash)
  }
  for (const journal of await storage.records<RestoreJournal>('journals')) {
    for (const file of journal.original) {
      if (file.before) referenced.add(file.before.hash)
      if (file.after) referenced.add(file.after.hash)
    }
  }
  await storage.collectBlobs(referenced)
}
