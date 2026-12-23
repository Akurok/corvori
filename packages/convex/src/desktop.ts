import { internalQuery } from './_generated/server'

/** Report active work across all users without exposing any session data. */
export const _busy = internalQuery({
  args: {},
  handler: async (ctx) => {
    if (await ctx.db.query('streams').first()) return true
    return !!await ctx.db.query('scheduledTaskRuns').withIndex('by_status',
      q => q.eq('status', 'running')).first()
  },
})
