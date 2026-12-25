import { memoryModels } from '@cv/core/memory-model'
import { defineSchema, defineTable } from 'convex/server'
import { tables as documentTables } from './validators/documents'
import { memorySchema, memoryVectorSchema } from './validators/memories'
import { memorySettings } from './validators/memoryModels'

import * as V from './validators'
import { execResultSchema } from './validators/execResults'
import { runSchema, taskSchema } from './validators/scheduledTasks'

const schemaValidation = true

// dprint-ignore
export default defineSchema({
  ...documentTables,
  toolkits: defineTable(V.toolkitSchema)
    .index('by_ownerId', ['ownerId'])
    .index('by_ownerId_root', ['ownerId', 'root']),

  mcpProtocolChecks: defineTable(V.protocolCheckSchema)
    .index('by_resultRef', ['resultRef'])
    .index('by_ownerId', ['ownerId']),

  sessionFolders: defineTable(V.sessionFolderSchema)
    .index('by_ownerId_position', ['ownerId', 'position'])
    .index('by_ownerId_parentId_position', ['ownerId', 'parentId', 'position'])
    .index('by_owner_parent_pinned_position', ['ownerId', 'parentId', 'pinned', 'position'])
    .index('by_owner_pinned_order', ['ownerId', 'pinned', 'pinnedAt']),

  sessions: defineTable(V.sessionSchema)
    .index('by_documentId', ['documentId'])
    .index('by_folderId', ['folderId'])
    .index('by_ownerId', ['ownerId'])
    .index('by_parentSessionId', ['parent.sessionId']),

  sessionState: defineTable(V.sessionStateSchema)
    .index('by_sessionId', ['sessionId']),

  scheduledTasks: defineTable(taskSchema)
    .index('by_owner_state', ['ownerId', 'state'])
    .index('by_agent', ['agentId'])
    .index('by_due', ['state', 'activeRunId', 'nextRunAt'])
    .searchIndex('search_tasks', { searchField: 'searchText', filterFields: ['ownerId'] }),

  scheduledTaskRuns: defineTable(runSchema)
    .index('by_status',['status'])
    .index('by_task_due', ['taskId', 'scheduledFor']),

  scheduledEvents: defineTable(V.scheduledEventSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_dedupeKey', ['sessionId', 'dedupeKey'])
    .index('by_targetStreamId', ['targetStreamId'])
    .index('by_messageId', ['messageId']),

  plans: defineTable(V.planSchema)
    .index('by_sessionId', ['sessionId']),

  planPresentations: defineTable(V.planPresentationSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_streamId_messageId_version', ['streamId', 'messageId', 'version']),

  todos: defineTable(V.todoSchema)
    .index('by_sessionId', ['sessionId']),

  sessionCache: defineTable(V.sessionCacheSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_agentId', ['sessionId', 'agentId'])
    .index('by_agentId', ['agentId']),

  promptEvaluations: defineTable(V.promptEvaluationSchema)
    .index('by_sessionId_state_finishedAt', ['sessionId', 'state', 'finishedAt'])
    .index('by_streamId', ['streamId']),

  promptEvaluationItems: defineTable(V.promptEvaluationItemSchema)
    .index('by_evaluationId_position', ['evaluationId', 'position']),

  agentHomes: defineTable(V.agentHomeSchema)
    .index('by_path', ['path'])
    .index('by_ownerId', ['ownerId']),

  skillUploads: defineTable(V.skillUploadSchema)
    .index('by_storageId', ['storageId']),

  skills: defineTable(V.skillSchema)
    .index('by_ownerId_name', ['ownerId', 'name']),

  agentSkills: defineTable(V.agentSkillSchema)
    .index('by_homeId_name', ['homeId', 'name'])
    .index('by_homeId_skillId', ['homeId', 'skillId'])
    .index('by_skillId', ['skillId']),

  agentFileOperations: defineTable(V.agentFileOperationSchema)
    .index('by_ownerId', ['ownerId'])
    .index('by_agentId', ['agentId']),

  agentMemories: defineTable(memorySchema)
    .index('by_agent_updated', ['agentId', 'updatedAt'])
    .searchIndex('text', { searchField: 'text', filterFields: ['agentId'] }),

  memorySettings: defineTable(memorySettings),

  memoryVectors: defineTable(memoryVectorSchema)
    .index('by_memory', ['memoryId', 'generation'])
    .index('by_generation', ['generation', 'pending'])
    .vectorIndex('harrier', {
      vectorField: 'harrier',
      dimensions: memoryModels.harrier.dimensions,
      filterFields: ['scope']
    })
    .vectorIndex('granite', {
      vectorField: 'granite',
      dimensions: memoryModels.granite.dimensions,
      filterFields: ['scope']
    }),

  agents: defineTable(V.agentSchema)
    .index('by_ownerId_lastSelectedAt', ['ownerId', 'lastSelectedAt'])
    .index('by_homeId', ['homeId'])
    .index('by_ownerId_name', ['ownerId', 'name'])
    .index('by_avatarId', ['avatarId']),

  users: defineTable(V.userSchema)
    .index('by_subject', ['subject']),

  avatars: defineTable(V.avatarSchema)
    .index('by_storageId', ['storageId'])
    .index('by_thumbStorageId', ['thumbStorageId']),

  userCategories: defineTable(V.userCategoriesSchema)
    .index('by_ownerId', ['ownerId']),

  settings: defineTable(V.settingsSchema)
    .index('by_ownerId', ['ownerId'])
    .index('by_avatarId', ['avatarId']),

  rateLimits: defineTable(V.rateLimitSchema)
    .index('by_key', ['key'])
    .index('by_expiresAt', ['expiresAt']),

  releaseState: defineTable(V.releaseStateSchema)
    .index('by_key', ['key']),

  prompts: defineTable(V.promptSchema)
    .index('by_ownerId_scope_order', ['ownerId', 'scope', 'order'])
    .index('by_agentId_scope_order', ['agentId', 'scope', 'order']),

  reminders: defineTable(V.reminderSchema)
    .index('by_ownerId_scope_order', ['ownerId', 'scope', 'order'])
    .index('by_agentId_scope_order', ['agentId', 'scope', 'order']),

  mcpServers: defineTable(V.mcpServerSchema)
    .index('by_toolkitId', ['toolkitId'])
    .index('by_ownerId_key', ['ownerId', 'key'])
    .index('by_ownerId_order', ['ownerId', 'order']),

  mcpRuntimes: defineTable(V.mcpRuntimeSchema)
    .index('by_state_updatedAt', ['state', 'updatedAt'])
    .index('by_ownerId_serverKey', ['ownerId', 'serverKey'])
    .index('by_ownerId', ['ownerId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_agentId', ['agentId'])
    .index('by_sessionId_agentId_serverKey', ['sessionId', 'agentId', 'serverKey']),

  mcpCleanups: defineTable(V.mcpCleanupSchema)
    .index('by_ownerId_serverKey', ['scope.ownerId', 'scope.serverId']),

  mcpOperations: defineTable(V.mcpOperationSchema)
    .index('by_sessionId_agentId', ['sessionId', 'agentId'])
    .index('by_contentId_toolCallId', ['contentId', 'toolCallId'])
    .index('by_streamId_delivered', ['streamId', 'delivered'])
    .index('by_runtimeId_state', ['runtimeId', 'state'])
    .index('by_messageId', ['messageId'])
    .index('by_state_acknowledged', ['state', 'acknowledged']),

  mcpTools: defineTable(V.mcpToolSchema)
    .index('by_serverId_order', ['serverId', 'order']),

  mcpCatalogs: defineTable(V.mcpCatalogSchema)
    .index('by_serverId', ['serverId'])
    .index('by_ownerId', ['ownerId']),

  mcpCatalogTools: defineTable(V.mcpCatalogToolSchema)
    .index('by_catalogId_order', ['catalogId', 'order'])
    .index('by_catalogId_name', ['catalogId', 'name'])
    .index('by_definitionRef', ['definitionRef']),

  mcpCatalogPins: defineTable(V.mcpCatalogPinSchema)
    .index('by_catalogId', ['catalogId'])
    .index('by_cacheId', ['cacheId']),

  mcpBrokerNames: defineTable(V.mcpBrokerNameSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_target', ['sessionId', 'kind', 'target'])
    .index('by_name', ['sessionId', 'kind', 'name']),

  discoveryPreviews: defineTable(V.discoveryPreviewSchema),

  modelCatalog: defineTable(V.catalogRowSchema)
    .index('by_generation', ['generation'])
    .index('by_connection_generation_order', ['connectionId', 'generation', 'order']),

  modelProviders: defineTable(V.modelProviderSchema)
    .index('by_ownerId_order', ['ownerId', 'order']),

  credentials: defineTable(V.credentialSchema)
    .index('by_ownerId_scope_ref', ['ownerId', 'scope', 'ref']),

  editorScripts: defineTable(V.editorScriptSchema)
    .index('by_ownerId_order', ['ownerId', 'order']),

  messages: defineTable(V.messageSchema)
    .index('by_sessionId_clientSendId', ['sessionId', 'clientSendId'])
    .index('by_sessionId_contextAnchor', ['sessionId', 'extra.anchorMessageId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_position', ['sessionId', 'position'])
    .index('by_sessionId_senderType', ['sessionId', 'sender.type'])
    .index('by_sessionId_sender', ['sessionId', 'sender.type', 'sender.id'])
    .index('by_sessionId_status_contextEligible', ['sessionId', 'status', 'contextEligible'])
    .index('by_sessionId_type_status', ['sessionId', 'type', 'status'])
    .index('by_replyTarget', ['replyTo.target.id'])
    .index('by_sessionId_quotedSender', ['sessionId', 'replyTo.sender.type', 'replyTo.sender.id'])
    .index('by_sender_status', ['sender.type', 'sender.id', 'status']),

  messageQuoteLinks: defineTable(V.messageQuoteLinkSchema)
    .index('by_messageId', ['messageId'])
    .index('by_sourceId', ['sourceId'])
    .index('by_sessionId_sender', ['sessionId', 'sender.type', 'sender.id']),

  changeSets: defineTable(V.changeSetSchema)
    .index('by_streamId', ['streamId'])
    .index('by_groupId', ['groupId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_finished_writersSettled', ['finished', 'writersSettled'])
    .index('by_messageId_version', ['messageId', 'version']),

  changeFiles: defineTable(V.changeFileSchema)
    .index('by_changeSetId', ['changeSetId'])
    .index('by_changeSetId_key', ['changeSetId', 'file.key'])
    .index('by_sessionId', ['sessionId']),

  messageContents: defineTable(V.messageContentSchema)
    .index('by_messageId_version_segment', ['messageId', 'version', 'segmentIndex'])
    .searchIndex('search_contents', { searchField: 'searchText', filterFields: ['sessionId'] }),

  streamDeltas: defineTable(V.streamDeltaSchema)
    .index('by_contentId_seq', ['contentId', 'seq'])
    .index('by_streamId', ['streamId']),

  displayProfiles: defineTable(V.displayProfileSchema)
    .index('by_target', ['kind', 'targetId']),

  sessionProfiles: defineTable(V.sessionProfileSchema)
    .index('by_sessionId_sender', ['sessionId', 'sender.type', 'sender.id'])
    .index('by_avatarId', ['avatarId']),

  sessionAuthors: defineTable(V.sessionAuthorSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_avatarId', ['avatarId']),

  sessionMembers: defineTable(V.sessionMemberSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_userId', ['sessionId', 'userId']),

  userSessions: defineTable(V.userSessionSchema)
    .index('by_folderId', ['folderId'])
    .index('by_user_group_activity', ['userId', 'hidden', 'groupKey', 'lastMessageAt'])
    .index('by_user_group_userHidden_activity', ['userId', 'hidden', 'groupKey', 'userHidden', 'lastMessageAt'])
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_userId', ['sessionId', 'userId'])
    .index('by_userId_hidden_lastMessageAt', ['userId', 'hidden', 'lastMessageAt'])
    .index('by_userId_hidden_userHidden_lastMessageAt', ['userId', 'hidden', 'userHidden', 'lastMessageAt'])
    .searchIndex('search_title', { searchField: 'title', filterFields: ['userId', 'hidden', 'userHidden'] }),

  notifications: defineTable(V.notificationSchema)
    .index('by_actorAvatarId', ['actorAvatarId'])
    .index('by_recipientId_attention', ['recipientId', 'attention', 'requestState'])
    .index('by_requestStreamId', ['request.streamId'])
    .index('by_recipient_status_attention_readAt', ['recipientId', 'status', 'attention', 'readAt'])
    .index('by_recipientId_sessionId', ['recipientId', 'sessionId'])
    .index('by_sessionId', ['sessionId']),

  notificationUnreadCounts: defineTable(V.notificationUnreadCountSchema)
    .index('by_recipientId', ['recipientId']),

  typing: defineTable(V.typingSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_userId', ['sessionId', 'userId'])
    .index('by_expiresAt', ['expiresAt']),

  sessionShares: defineTable(V.sessionShareSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_tokenHash', ['tokenHash']),

  sessionAgents: defineTable(V.sessionAgentSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_agentId', ['sessionId', 'agentId'])
    .index('by_agentId', ['agentId']),

  streams: defineTable(V.streamSchema)
    .index('by_changeGroupId', ['changeGroupId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_leaseExpiresAt', ['leaseExpiresAt'])
    .index('by_agentId', ['agentId'])
    .index('by_invokedBy', ['invokedBy']),

  attachments: defineTable(V.attachmentSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_filename', ['sessionId', 'filename'])
    .index('by_messageId', ['messageId'])
    .index('by_streamId', ['streamId'])
    .index('by_fileId', ['fileId']),

  attachmentFiles: defineTable(V.attachmentFileSchema)
    .index('by_storageId', ['storageId']),

  sessionFileOperations: defineTable(V.sessionFileOperationSchema)
    .index('by_nextAttemptAt', ['nextAttemptAt']),

  sessionTaskDirectories: defineTable(V.sessionTaskDirectorySchema)
    .index('by_rootId_name', ['rootId', 'name']),

  attachmentSends: defineTable(V.attachmentSendSchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_expiresAt', ['sessionId', 'expiresAt'])
    .index('by_sessionId_clientSendId', ['sessionId', 'clientSendId'])
    .index('by_expiresAt', ['expiresAt']),

  attachmentTransfers: defineTable(V.attachmentTransferSchema)
    .index('by_streamId', ['streamId'])
    .index('by_contentId_callId', ['contentId', 'callId'])
    .index('by_cleaned_expiresAt', ['cleaned', 'expiresAt']),

  attachmentCursors: defineTable(V.attachmentCursorSchema)
    .index('by_operationId', ['operationId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_expiresAt', ['expiresAt']),

  attachmentCursorReceipts: defineTable(V.attachmentCursorReceiptSchema)
    .index('by_call', ['messageId', 'callId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_expiresAt', ['expiresAt']),

  offloadedOutputs: defineTable(V.offloadedOutputSchema)
    .index('by_streamId', ['streamId']),

  execResults: defineTable(execResultSchema)
    .index('by_sessionId_number', ['sessionId', 'number'])
    .index('by_messageId_version_call', ['messageId', 'version', 'toolCallId', 'sequence'])
    .index('by_storageId', ['storageId']),

  shellReferences: defineTable(V.shellReferenceSchema)
    .index('by_messageId_version', ['messageId', 'version'])
    .index('by_sessionId_number', ['sessionId', 'number'])
    .index('by_sessionId_jobId', ['sessionId', 'jobId']),

  shellJobs: defineTable(V.shellJobSchema)
    .index('by_agentId', ['agentId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_sessionId_jobId', ['sessionId', 'jobId'])
    .index('by_heartbeatAt', ['heartbeatAt']),

  shellOutputDeliveries: defineTable(V.shellOutputDeliverySchema)
    .index('by_sessionId', ['sessionId'])
    .index('by_reader_job', ['sessionId', 'agentId', 'workspaceId', 'jobId'])
    .index('by_source', ['messageId', 'version', 'partId']),
}, { schemaValidation })
