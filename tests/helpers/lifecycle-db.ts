import { type Value, compareValues } from 'convex/values'

type Row = Record<string, unknown> & { _id: string }

/** Models indexed lifecycle records, scheduling, and storage cleanup. */
export function lifecycleDatabase(seed: Record<string, Row[]> = {}) {
  const tables = new Map(Object.entries(seed))
  const scheduled: { args: Record<string, unknown>; at: number }[] = []
  const cancelled: unknown[] = []
  const deletedStorage: string[] = []
  let sequence = 0
  const rows = (table: string) => {
    if (!tables.has(table)) tables.set(table, [])
    return tables.get(table)!
  }
  const get = async (id: string) =>
    [...tables.values()].flat().find((row) => row._id === id) ?? null
  const ctx = {
    db: {
      get,
      system: {
        get: async (table: string, id: string) =>
          rows(table).find((row) => row._id === id) ?? null,
      },
      patch: async (id: string, patch: Record<string, unknown>) => {
        const row = await get(id)
        if (!row) throw new Error('Missing fixture row')
        Object.assign(row, patch)
      },
      insert: async (table: string, value: Record<string, unknown>) => {
        const id = `${table}_${++sequence}`
        rows(table).push({ _id: id, ...value })
        return id
      },
      delete: async (id: string) => {
        for (const entries of tables.values()) {
          const index = entries.findIndex((row) => row._id === id)
          if (index >= 0) entries.splice(index, 1)
        }
      },
      query: (table: string) => {
        const predicates: ((row: Row) => boolean)[] = []
        const field = (row: Row, key: string) =>
          key
            .split('.')
            .reduce<unknown>((value, key) => (value as Row)?.[key], row)
        const range = {
          eq: (key: string, value: unknown) => {
            predicates.push((row) => field(row, key) === value)
            return range
          },
          gte: (key: string, value: Value) => {
            predicates.push(
              (row) => compareValues(field(row, key) as Value, value) >= 0,
            )
            return range
          },
          lt: (key: string, value: Value) => {
            predicates.push(
              (row) => compareValues(field(row, key) as Value, value) < 0,
            )
            return range
          },
          gt: (key: string, value: number) => {
            predicates.push((row) => Number(field(row, key)) > value)
            return range
          },
        }
        const selected = () =>
          rows(table).filter((row) =>
            predicates.every((predicate) => predicate(row)),
          )
        const query = {
          withIndex: (
            _name: string,
            select?: (index: typeof range) => unknown,
          ) => {
            select?.(range)
            return query
          },
          collect: async () => selected(),
          first: async () => selected()[0] ?? null,
          unique: async () => selected()[0] ?? null,
          order: () => query,
          take: async (count: number) => selected().slice(0, count),
          paginate: async ({
            cursor,
            numItems,
          }: {
            cursor: string | null
            numItems: number
          }) => {
            const entries = selected()
            const offset = Number(cursor ?? 0)
            const end = offset + numItems
            return {
              page: entries.slice(offset, end),
              isDone: end >= entries.length,
              continueCursor: String(end),
            }
          },
          async *[Symbol.asyncIterator]() {
            yield* selected()
          },
        }
        return query
      },
    },
    scheduler: {
      runAfter: async (
        delay: number,
        _fn: unknown,
        args: Record<string, unknown>,
      ) => {
        scheduled.push({ args, at: Date.now() + delay })
        const id = `job_${scheduled.length}`
        rows('_scheduled_functions').push({
          _id: id,
          state: { kind: 'pending' },
        })
        return id
      },
      runAt: async (
        at: number,
        _fn: unknown,
        args: Record<string, unknown>,
      ) => {
        scheduled.push({ args, at })
        return `job_${scheduled.length}`
      },
      cancel: async (id: unknown) => {
        cancelled.push(id)
      },
    },
    storage: {
      delete: async (id: string) => {
        deletedStorage.push(id)
      },
    },
  }
  return { ctx: ctx as never, rows, scheduled, cancelled, deletedStorage }
}
