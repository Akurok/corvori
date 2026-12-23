import { v } from 'convex/values'

import { internalMutation, internalQuery } from './_generated/server'
import { authMutation, authQuery } from './functions'
import * as SessionArchive from './model/session/archive'
import * as AuthorProfiles from './model/session/authorProfiles'
import * as Browser from './model/session/browser'
import * as SessionFiles from './model/session/sessionFiles'
import * as Sessions from './model/session/sessions'
import * as SessionState from './model/session/state'
import * as SessionTitles from './model/session/title'
import { approvalModeValidator, revokeSessionApprovalValidator } from './validators/approvals'
import { changeBrowserAccess } from './validators/browser'
import { confirmSessionProfileAvatarValidator, sessionProfileTargetValidator, updateSessionProfileValidator } from './validators/sessionAuthors'
import { sessionModeValidator } from './validators/sessionModes'
import * as V from './validators/sessions'

export const create = authMutation({
  args: {
    folderId: v.optional(v.id('sessionFolders')),
    title: v.optional(v.string()),
    activeAgentId: v.optional(v.id('agents')),
    mode: v.optional(sessionModeValidator),
    approvalMode: v.optional(approvalModeValidator),
  },
  handler: Sessions.create,
})

export const list = authQuery({
  args: V.listSessionsArgsValidator.fields,
  handler: Sessions.list,
})

export const get = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Sessions.get,
})

export const sidebarItem = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Sessions.getSidebarItem,
})

export const authorProfile = authQuery({
  args: sessionProfileTargetValidator.fields,
  handler: AuthorProfiles.getProfile,
})

export const editableAuthorProfile = authQuery({
  args: sessionProfileTargetValidator.fields,
  handler: AuthorProfiles.getEditableProfile,
})

export const importedAuthors = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: AuthorProfiles.listImportedAuthors,
})

export const updateAuthorProfile = authMutation({
  args: updateSessionProfileValidator.fields,
  handler: AuthorProfiles.updateProfile,
})

export const _confirmAuthorAvatar = internalMutation({
  args: { ...confirmSessionProfileAvatarValidator.fields, subject: v.string() },
  handler: AuthorProfiles.confirmProfileAvatar,
})

export const _archivedAuthorKinds = internalQuery({
  args: {
    sessionId: v.id('sessions'),
    ids: v.array(v.id('sessionAuthors')),
  },
  handler: AuthorProfiles.getArchivedAuthorKinds,
})

export const getLogUrls = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Sessions.getLogUrls,
})

export const getState = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Sessions.getStateView,
})

export const browserAccess = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Browser.current,
})

export const setBrowserAccess = authMutation({
  args: changeBrowserAccess.fields,
  handler: Browser.change,
})

export const getPermissions = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Sessions.getPermissions,
})

export const revokeApproval = authMutation({
  args: revokeSessionApprovalValidator.fields,
  handler: Sessions.revokeApproval,
})

export const update = authMutation({
  args: V.updateSessionArgsValidator.fields,
  handler: Sessions.update,
})

export const setModel = authMutation({
  args: {
    sessionId: v.id('sessions'),
    modelId: v.string(),
    reasoningEffort: v.string(),
  },
  handler: Sessions.setModel,
})

export const setReasoningEffort = authMutation({
  args: { sessionId: v.id('sessions'), reasoningEffort: v.string() },
  handler: Sessions.setReasoningEffort,
})

export const getMode = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Sessions.getMemberMode,
})

export const setMode = authMutation({
  args: { sessionId: v.id('sessions'), mode: sessionModeValidator },
  handler: Sessions.setMode,
})

export const setApprovalMode = authMutation({
  args: {
    sessionId: v.id('sessions'),
    mode: approvalModeValidator,
  },
  handler: Sessions.setApprovalMode,
})

export const setDisabled = authMutation({
  args: { sessionId: v.id('sessions'), disabled: v.boolean() },
  handler: Sessions.setDisabled,
})

export const setHidden = authMutation({
  args: { sessionId: v.id('sessions'), hidden: v.boolean() },
  handler: Sessions.setHidden,
})

export const remove = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Sessions.remove,
})

export const removeAll = authMutation({
  args: {},
  handler: Sessions.removeAll,
})

export const _exportOne = internalQuery({
  args: { sessionId: v.id('sessions'), subject: v.string() },
  handler: SessionArchive.exportOne,
})

export const _importOne = internalMutation({
  args: V.importSessionArgsValidator,
  handler: SessionArchive.importOne,
})

export const _getMode = internalQuery({
  args: { sessionId: v.id('sessions') },
  handler: (ctx, { sessionId }) => Sessions.getMode(ctx, sessionId),
})

export const _getApprovals = internalQuery({
  args: { sessionId: v.id('sessions') },
  handler: (ctx, { sessionId }) => SessionState.getApprovals(ctx, sessionId),
})

export const _getTitleContext = internalQuery({
  args: {
    sessionId: v.id('sessions'),
    assistantText: v.optional(v.string()),
  },
  handler: SessionTitles._getTitleContext,
})

export const _getRegenerateTitleContext = internalQuery({
  args: { sessionId: v.id('sessions'), subject: v.string() },
  handler: SessionTitles._getRegenerateTitleContext,
})

export const _patchTitle = internalMutation({
  args: { sessionId: v.id('sessions'), title: v.string() },
  handler: SessionTitles._patchTitle,
})

export const _patchEnvironment = internalMutation({
  args: { sessionId: v.id('sessions'), environment: V.environmentValidator },
  handler: Sessions._patchEnvironment,
})

export const _getWorkspaceContext = internalQuery({
  args: { sessionId: v.id('sessions'), subject: v.string() },
  handler: Sessions._getWorkspaceContext,
})

export const _getMemberWorkspaceContext = internalQuery({
  args: { sessionId: v.id('sessions'), subject: v.string() },
  handler: Sessions._getMemberWorkspaceContext,
})

export const _patchSessionLog = internalMutation({
  args: { sessionId: v.id('sessions'), storageId: v.id('_storage') },
  handler: Sessions._patchSessionLog,
})

export const _beginDuplicate = internalMutation({
  args: {
    sessionId: v.id('sessions'),
    title: v.optional(v.string()),
    subject: v.string(),
    token: v.string(),
  },
  handler: SessionFiles.beginDuplicate,
})

export const _claimSessionFiles = internalMutation({
  args: { operationId: v.id('sessionFileOperations'), immediate: v.boolean() },
  handler: (ctx, args) => SessionFiles.claim(ctx, args.operationId, args.immediate),
})

export const _finishSessionFiles = internalMutation({
  args: {
    operationId: v.id('sessionFileOperations'),
    attempt: v.number(),
    success: v.boolean(),
  },
  handler: (ctx, args) =>
    SessionFiles.finish(ctx, args.operationId, args.attempt, args.success),
})

export const _sweepSessionFiles = internalMutation({
  args: {},
  handler: SessionFiles.sweep,
})
