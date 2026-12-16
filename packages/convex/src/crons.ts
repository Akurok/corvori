import { cronJobs } from 'convex/server'

import { internal } from './_generated/api'

const crons = cronJobs()

crons.interval(
  'expire interrupted attachment sends',
  { minutes: 1 },
  internal.chat._sweepAttachmentSends,
)

crons.daily(
  'prune abandoned join avatar uploads',
  { hourUTC: 2, minuteUTC: 30 },
  internal.avatars._sweepJoinFiles,
  {},
)

crons.daily(
  'prune orphaned MCP definitions',
  { hourUTC: 4, minuteUTC: 0 },
  internal.mcpCatalogs._sweepOrphans,
  {},
)

crons.daily(
  'prune orphaned attachments',
  { hourUTC: 3, minuteUTC: 0 },
  internal.attachments.pruneOrphans,
)

crons.interval(
  'prune expired attachment operations',
  { hours: 1 },
  internal.attachments._pruneCursors,
)

crons.interval(
  'recover expired chat streams',
  { minutes: 1 },
  internal.streams.prune,
)

crons.interval(
  'recover unfinished checkpoints for ended turns',
  { minutes: 1 },
  internal.chat._reconcileFinishedChanges,
  {},
)

crons.daily(
  'prune orphaned tool outputs',
  { hourUTC: 3, minuteUTC: 30 },
  internal.streams.pruneOrphanedOutputs,
  {},
)

crons.interval(
  'prune stale typing indicators',
  { minutes: 5 },
  internal.typing.prune,
)

crons.interval(
  'recover stale shell job watchers',
  { minutes: 5 },
  internal.shellJobs.refresh,
)

crons.interval(
  'reconcile MCP runtimes',
  { minutes: 1 },
  internal.actions.mcp._reconcile,
)

crons.interval(
  'reconcile MCP operations',
  { minutes: 1 },
  internal.actions.mcpOperations._reconcile,
)

crons.interval(
  'recover attachment transfers and session file operations',
  { minutes: 1 },
  internal.sessions._sweepSessionFiles,
)

crons.interval(
  'prune ordinary notification retention overflow',
  { hours: 1 },
  internal.notifications._pruneRetention,
  {},
)

crons.interval(
  'recover overdue tasks',
  { minutes: 1 },
  internal.scheduledTasks._recover,
)

export default crons
