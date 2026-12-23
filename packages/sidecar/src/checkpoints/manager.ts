import type { ChangePublication } from '@cv/core/types/changes'
import type { FolderWorkspace } from '@cv/core/types/workspace'

import { extendBaseline } from './baseline'
import { removeSessionCheckpoints } from './cleanup'
import { checkpointKey, CheckpointOperations, CheckpointScans, groupKey, sessionKey, type SnapshotOptions } from './coordination'
import { type FileTransition, forwardGroupChanges, markConcurrentShellOverlap } from './forward'
import { captureScopes, cloneGroup, createGroup, enrollParticipant, initialCaptureScopes } from './group'
import { CaptureJobs } from './jobs'
import { recoverCaptures, recoverSealedBaseline } from './recovery'
import { journalScopes, recoverJournal, restore } from './restore'
import { type CheckpointScope, pathScopes, sameScope } from './scope'
import { sealCheckpoint } from './seal'
import { captureFile, sameFile } from './snapshot'
import { CheckpointStorage } from './storage'
import { trackFile } from './track-file'
import type { BeginCapture, CaptureGroup, Checkpoint, FileState, FinishCapture, RestoreInput, RestoreJournal } from './types'

export type CheckpointWriter = {
  groupId: string | null
  waited: boolean
  reserveDirectory: (path: string) => Promise<void>
  trackFile: (target: string, workspace?: FolderWorkspace) => Promise<void>
  trackJob: (...pids: (number | undefined)[]) => Promise<void>
  retainCapture: () => () => void
}

type WriteOptions = {
  captureGroupId?: string | null
  signal?: AbortSignal
}

/** Coordinates optimistic capture groups and restoration across canonical workspace roots. */
export class CheckpointManager {
  private groups = new Map<string, CaptureGroup>()
  private pendingCaptures = new Map<symbol, BeginCapture>()
  private initialized?: Promise<void>
  private readyDone = false
  private operations = new CheckpointOperations()
  private scans: CheckpointScans
  private jobs = new CaptureJobs()

  constructor(
    readonly storage = new CheckpointStorage(),
    options: SnapshotOptions = {},
  ) {
    this.scans = new CheckpointScans(options)
  }

  async begin(input: BeginCapture) {
    const attempt = Symbol()
    this.pendingCaptures.set(attempt, input)
    try {
      await this.ready()
      let requested: CheckpointScope[] = []
      return await this.operations.run(
        () => ({
          scopes: [...this.groupScopes(input.groupId), ...requested],
          keys: [groupKey(input.groupId), sessionKey(input.sessionId)],
        }),
        () => this.beginCapture(input, requested),
        {
          prepare: async () => {
            requested = await initialCaptureScopes(input)
          },
        },
      )
    } finally {
      this.pendingCaptures.delete(attempt)
    }
  }

  private async beginCapture(input: BeginCapture, requested: CheckpointScope[]) {
    const existing = this.groups.get(input.groupId)
    if (existing?.released) throw new Error('Capture group has already ended')
    if (existing?.interrupted && (await this.jobs.has(existing))) {
      return { queued: true }
    }

    const group = existing ? cloneGroup(existing) : createGroup(input)

    await recoverSealedBaseline(this.storage, group)
    await extendBaseline(this.storage, this.scans, group, requested)
    enrollParticipant(group, input)

    if (group.interrupted) {
      group.interrupted = false
      group.shellPids = []
    }

    await this.persistReservation(group)
    this.groups.set(group.id, group)
    return { queued: false }
  }

  private async fenceFailedCapture(group: CaptureGroup) {
    // Rename can succeed before a directory sync fails. Keep any such
    // reservation fenced and reconcile it on the next begin.
    const stored = await this.storage
      .read<CaptureGroup>('groups', group.id)
      .catch(() => group)
    if (stored) this.groups.set(group.id, { ...stored, interrupted: true })
  }

  /** Serializes atomic writes on overlapping paths and forwards deltas to concurrent turns. */
  async write<T>(
    sessionId: string,
    targets: (string | CheckpointScope)[],
    fn: (writer: CheckpointWriter) => Promise<T>,
    options?: WriteOptions,
  ) {
    const scopes = targets.map((target) =>
      typeof target === 'string' ? { path: target } : target
    )
    const waitedForReady = !this.readyDone
    await this.ready()
    return this.operations.run(
      () => ({
        scopes,
        keys: [sessionKey(sessionId), ...this.sessionGroupKeys(sessionId)],
      }),
      async ({ waited }) => {
        const group = this.writeGroup(sessionId, options?.captureGroupId)
        if (group?.interrupted) {
          throw new Error('Workspace capture was interrupted; wait for reconciliation')
        }
        const tracked = new Map<string, FileState | undefined>()
        try {
          return await fn(
            this.writer(group, scopes, tracked, waitedForReady || waited),
          )
        } finally {
          await this.forwardTracked(group?.id ?? null, tracked)
        }
      },
      { signal: options?.signal },
    )
  }

  private writer(
    group: CaptureGroup | undefined,
    scopes: CheckpointScope[],
    tracked: Map<string, FileState | undefined>,
    waited: boolean,
  ): CheckpointWriter {
    return {
      groupId: group?.id ?? null,
      waited,
      reserveDirectory: (path) => this.reserveDirectory(group, scopes, path),
      trackFile: async (target, workspace) => {
        const result = await trackFile(this.storage, scopes, group, target, workspace)
        if (result.captured && !tracked.has(target)) {
          tracked.set(target, result.state)
        }
      },
      trackJob: (...pids) => this.trackJob(group, scopes, pids),
      retainCapture: () => this.jobs.retain(group?.id),
    }
  }

  private async forwardTracked(
    ownerGroupId: string | null,
    tracked: Map<string, FileState | undefined>,
  ) {
    if (!tracked.size) return
    const changes: FileTransition[] = []
    for (const [target, before] of tracked) {
      const after = await captureFile(this.storage, target).catch(() => undefined)
      if (!sameFile(before, after)) changes.push({ target, before, after })
    }
    await forwardGroupChanges(this.storage, this.groups, ownerGroupId, changes)
  }

  private async reserveDirectory(
    group: CaptureGroup | undefined,
    scopes: CheckpointScope[],
    path: string,
  ) {
    if (!group) return
    const requested = { path }
    if (!scopes.some((scope) => sameScope(scope, requested))) {
      throw new Error('Directory is outside the checkpoint write scope')
    }
    if (!captureScopes(group).some((scope) => sameScope(scope, requested))) {
      const next = cloneGroup(group)
      await extendBaseline(this.storage, this.scans, next, [requested])
      await this.persistReservation(next)
      Object.assign(group, next)
    }
    await markConcurrentShellOverlap(this.storage, this.groups, group.id, [requested])
  }

  finish(input: FinishCapture) {
    return this.finalize(input.groupId, input.checkpointId, async () => {
      const saved = await this.storage.read<Checkpoint>(
        'checkpoints',
        input.checkpointId,
      )
      if (saved) return this.finishSaved(input.groupId, saved)

      const group = this.groups.get(input.groupId)
      if (!group || group.released) return { released: true }
      await recoverSealedBaseline(this.storage, group)

      for (const id of input.pendingParticipants ?? []) {
        if (!group.participants.some((item) => item.id === id)) {
          const first = group.participants[0]!
          group.participants.push({ ...first, id, finished: false })
        }
      }

      const participant = group.participants.find((item) =>
        item.id === input.participantId
      )
      if (participant?.completedCheckpoint === input.checkpointId) {
        return { released: await this.releaseIfFinished(group) }
      }
      if (participant) participant.finished = true

      let result: ChangePublication | undefined
      const shouldSeal = input.root || group.sealed
      if (input.root) group.sealed = true
      if (shouldSeal) result = await this.seal(group, input.checkpointId)
      if (participant) participant.completedCheckpoint = input.checkpointId

      const released = await this.releaseIfFinished(group)

      return { publication: result, released }
    })
  }

  private async finalize<T>(
    groupId: string,
    checkpointId: string,
    operation: () => Promise<T>,
  ) {
    await this.ready()
    return this.operations.run(
      () => ({
        scopes: this.groupScopes(groupId),
        keys: [groupKey(groupId), checkpointKey(checkpointId)],
      }),
      operation,
    )
  }

  async read(checkpointId: string) {
    await this.ready()
    return this.operations.run(
      () => ({ keys: [checkpointKey(checkpointId)] }),
      () => this.storage.read<Checkpoint>('checkpoints', checkpointId),
    )
  }

  async restore(input: RestoreInput, signal?: AbortSignal) {
    const initial = await this.read(input.checkpointId)
    if (!initial || initial.sessionId !== input.sessionId) {
      throw new Error('Checkpoint not found')
    }

    const journal = await this.storage.read<RestoreJournal>('journals', initial.id)
    const recovery = journal ? journalScopes(journal) : []
    return this.operations.run(
      () => ({
        scopes: [...pathScopes(initial.files.map((file) => file.target)), ...recovery],
        keys: [checkpointKey(initial.id)],
      }),
      () => this.restoreCheckpoint(input),
      { signal },
    )
  }

  private async restoreCheckpoint(input: RestoreInput) {
    const checkpoint = await this.storage.read<Checkpoint>(
      'checkpoints',
      input.checkpointId,
    )
    if (!checkpoint || checkpoint.sessionId !== input.sessionId) {
      throw new Error('Checkpoint not found')
    }

    const journal = await this.storage.read<RestoreJournal>(
      'journals',
      checkpoint.id,
    )
    if (journal) await recoverJournal(this.storage, journal)
    const { result, applied } = await restore(this.storage, checkpoint, input)
    await forwardGroupChanges(this.storage, this.groups, null, applied)
    return result
  }

  /** Checks lingering jobs after their turn has ended and seals only their new delta. */
  settle(groupId: string, checkpointId: string) {
    return this.finalize(groupId, checkpointId, async () => {
      const saved = await this.storage.read<Checkpoint>(
        'checkpoints',
        checkpointId,
      )
      if (saved) return this.finishSaved(groupId, saved)

      const group = this.groups.get(groupId)
      if (!group || group.released) return { released: true }
      const pending = group.participants.some((participant) => !participant.finished) // prettier-ignore
      if (pending || (await this.jobs.has(group))) return { released: false }
      await recoverSealedBaseline(this.storage, group)

      const result = group.sealed
        ? await this.seal(group, checkpointId)
        : undefined

      const released = await this.releaseIfFinished(group)

      return { publication: result, released }
    })
  }

  async removeSession(sessionId: string) {
    await this.ready()
    return this.operations.run(
      () => ({ exclusive: true }),
      async () => {
        await removeSessionCheckpoints(
          this.storage,
          this.groups,
          sessionId,
          (group) => this.jobs.has(group),
        )
      },
    )
  }

  /** Persists a spawned auxiliary process after write() has released operations. */
  async trackProcess(
    groupId: string | null,
    scopes: CheckpointScope[],
    ...pids: (number | undefined)[]
  ) {
    if (!pids.some(Boolean) && !scopes.length) return
    await this.ready()
    return this.operations.run(
      () => ({
        scopes,
        keys: groupId ? [groupKey(groupId)] : [],
      }),
      async () => {
        const group = groupId ? this.groups.get(groupId) : undefined
        if (group?.released) return
        await this.trackJob(group, scopes, pids)
      },
    )
  }

  private async trackJob(
    group: CaptureGroup | undefined,
    scopes: CheckpointScope[],
    pids: (number | undefined)[],
  ) {
    await markConcurrentShellOverlap(
      this.storage,
      this.groups,
      group?.id ?? null,
      scopes,
    )
    const processes = pids.filter((pid): pid is number => !!pid)
    if (!group || !processes.length) return

    group.shellPids = [...new Set([...(group.shellPids ?? []), ...processes])]
    await this.saveGroup(group)
  }

  async finishJob(sessionId: string, ...pids: (number | undefined)[]) {
    if (!pids.some(Boolean)) return

    await this.ready()
    return this.operations.run(
      () => ({
        keys: [sessionKey(sessionId), ...this.sessionGroupKeys(sessionId)],
      }),
      async () => {
        for (const group of this.sessionGroups(sessionId)) {
          if (!group.shellPids?.some((pid) => pids.includes(pid))) continue
          const shellPids = group.shellPids.filter((pid) => !pids.includes(pid))
          await this.saveGroup({ ...group, shellPids })
          group.shellPids = shellPids
        }
      },
    )
  }

  /** Prevents home relocation while a turn is using the resolved workspace. */
  async homeReserved(homeId: string) {
    await this.ready()
    const usesHome = (workspace: FolderWorkspace) =>
      (workspace.agentHome?.homeId ?? workspace.agentHome?.agentId) === homeId
    return (
      [...this.pendingCaptures.values()].some((input) => usesHome(input.workspace))
      || [...this.groups.values()].some((group) =>
        !group.released
        && group.participants.some((participant) => usesHome(participant.workspace))
      )
    )
  }

  async reserved(sessionId: string) {
    await this.ready()
    return (
      [...this.pendingCaptures.values()].some((input) => input.sessionId === sessionId)
      || this.sessionGroups(sessionId).some((group) => !group.released)
    )
  }

  private sessionGroups(sessionId: string) {
    return [...this.groups.values()].filter((group) =>
      group.participants.some((participant) => participant.sessionId === sessionId)
    )
  }

  private sessionGroupKeys(sessionId: string) {
    return this.sessionGroups(sessionId).map((group) => groupKey(group.id))
  }

  private writeGroup(sessionId: string, groupId?: string | null) {
    if (groupId === null) return
    const groups = this.sessionGroups(sessionId)
    if (groupId !== undefined) {
      const owner = groups.find((group) => group.id === groupId && !group.released)
      if (!owner) throw new Error('Shell capture group has already ended')
      return owner
    }
    return groups.find((group) =>
      !group.released
      && group.participants.some((item) => item.sessionId === sessionId && !item.finished)
    )
  }

  private groupScopes(groupId: string) {
    const group = this.groups.get(groupId)
    return group ? captureScopes(group) : []
  }

  private ready() {
    return (this.initialized ??= this.initialize())
  }

  private async initialize() {
    const recovered = await recoverCaptures(this.storage)
    this.groups = recovered.groups
    this.readyDone = true
  }

  private async seal(group: CaptureGroup, id: string) {
    const sealed = await sealCheckpoint(this.storage, this.scans, group, id)
    await forwardGroupChanges(this.storage, this.groups, group.id, sealed.files)
    return sealed.publication
  }

  private async finishSaved(groupId: string, checkpoint: Checkpoint) {
    if (checkpoint.groupId !== groupId) {
      throw new Error('Checkpoint belongs to another capture group')
    }
    const group = this.groups.get(groupId)
    if (group?.pendingCheckpoint === checkpoint.id) {
      await recoverSealedBaseline(this.storage, group)
    }
    return {
      publication: checkpoint.publication,
      released: group ? await this.releaseIfFinished(group) : true,
    }
  }

  private async releaseIfFinished(group: CaptureGroup) {
    if (group.released) return true
    const finished = group.participants.every((participant) => participant.finished)
    const released = finished && !(await this.jobs.has(group))
    await this.saveGroup({ ...group, released })
    group.released = released
    return released
  }

  private saveGroup(group: CaptureGroup) {
    return this.storage.save('groups', group.id, group)
  }

  private async persistReservation(group: CaptureGroup) {
    try {
      await this.saveGroup(group)
    } catch (error) {
      await this.fenceFailedCapture(group)
      throw error
    }
  }
}

let manager: CheckpointManager | undefined
export function checkpoints() {
  return (manager ??= new CheckpointManager())
}

export async function finishCheckpointJob(
  sessionId: string,
  ...pids: (number | undefined)[]
) {
  await manager?.finishJob(sessionId, ...pids)
}
