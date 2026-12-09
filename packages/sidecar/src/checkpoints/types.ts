import type { ChangePublication } from '@cv/core/types/changes'
import type { FolderWorkspace } from '@cv/core/types/workspace'

import type { CheckpointScope } from './scope'

export type FileState = {
  hash: string
  mode: number
  size: number
  symlink?: boolean
}

export type Snapshot = Record<string, FileState>

export type CheckpointFile = {
  target: string
  path: string
  before?: FileState
  after?: FileState
  reverted?: boolean
}

export type Checkpoint = {
  version: 1
  id: string
  sessionId: string
  groupId: string
  roots: string[]
  files: CheckpointFile[]
  publication: ChangePublication
  stale?: true
  operation?: { id: string; direction: 'revert' | 'reapply' }
}

export type Participant = {
  id: string
  sessionId: string
  workspace: FolderWorkspace
  finished: boolean
  completedCheckpoint?: string
}

export type CaptureGroup = {
  version: 1
  id: string
  sessionId: string
  roots: string[]
  scopes?: CheckpointScope[]
  participants: Participant[]
  baseline: Snapshot
  explicit: string[]
  excluded: string[]
  unavailable?: string[]
  issues: string[]
  sealed: boolean
  released: boolean
  interrupted?: boolean
  concurrentShellOverlap?: boolean
  pendingCheckpoint?: string
  shellPids?: number[]
}

export type BeginCapture = {
  root?: boolean
  groupId: string
  participantId: string
  sessionId: string
  workspace: FolderWorkspace
}

export type FinishCapture = {
  groupId: string
  participantId: string
  checkpointId: string
  root: boolean
  pendingParticipants?: string[]
}

export type RestoreInput = {
  checkpointId: string
  sessionId: string
  operationId: string
  revision: number
  direction: 'revert' | 'reapply'
  workspace: FolderWorkspace
  allowedPaths: string[]
  workspaces?: FolderWorkspace[]
}

export type RestoreJournal = {
  version: 1
  checkpointId: string
  operationId: string
  roots: string[]
  original: CheckpointFile[]
  committed: boolean
  blocked?: string
}
