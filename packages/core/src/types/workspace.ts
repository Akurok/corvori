import type { AgentHome } from '../skills/types'

export type WorkspaceTextLink = {
  kind: 'text'
  path: string
  content: string
  truncated: boolean
}

export type WorkspaceBinaryLink = {
  kind: 'binary'
  path: string
  base64: string
  mediaType: string
  filename: string
}

export type WorkspaceDirectoryLink = {
  kind: 'directory'
  path: string
  entries: string[]
  truncated: boolean
}

export type WorkspaceFileLink =
  | WorkspaceTextLink
  | WorkspaceBinaryLink
  | WorkspaceDirectoryLink
  | WorkspaceSkippedLink

/** A binary link cached at send time. */
export type WorkspaceBinaryRefLink<TStorageId extends string = string> = {
  kind: 'binary-ref'
  path: string
  storageId: TStorageId
  mediaType: string
  filename: string
}

/** A link deliberately not injected (e.g. over the binary size cap). */
export type WorkspaceSkippedLink = {
  kind: 'skipped'
  path: string
  reason: string
}

/**
 * What a persisted `file-link` part may carry.
 * `TStorageId` lets Convex callers keep their `Id<'_storage'>`.
 */
export type WorkspaceLinkSnapshot<TStorageId extends string = string> =
  | WorkspaceTextLink
  | WorkspaceDirectoryLink
  | WorkspaceBinaryRefLink<TStorageId>
  | WorkspaceSkippedLink

export type WorkspaceFileListing = { files: string[]; truncated: boolean }

/** Folder-owned authority passed only across authenticated server boundaries. */
export type FolderWorkspace = {
  agentHome?: AgentHome
  agentOnly?: boolean
  /** Session file access is resolved by the sidecar using the trusted session ID. */
  sessionFiles?: boolean
  sessionOnly?: boolean
  fileScope?: 'workspace' | 'agent' | 'session'
  approvalRoot?: string
  workspaceId: string
  folderId?: string
  revision?: number
  path: string
  label: string
  sources?: {
    id: string
    path: string
    label: string
    discoverSkills?: boolean
    discoverToolkits?: boolean
  }[]
}
