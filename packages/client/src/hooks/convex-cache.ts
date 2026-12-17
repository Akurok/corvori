import { ConvexQueryCacheContext } from 'convex-helpers/react/cache/provider'
import { type OptionalRestArgsOrSkip, type RequestForQueries, useQueries as useQueriesCore } from 'convex/react'
import { type FunctionArgs, type FunctionReference, type FunctionReturnType, getFunctionName } from 'convex/server'
import { convexToJson } from 'convex/values'
import { useContext, useEffect, useMemo } from 'react'

type QueryRef = FunctionReference<'query'>

type QueryEntries = Record<string, Pick<RequestForQueries[string], 'query' | 'args'>>

const nextSubId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`

function createQueryKey<Query extends QueryRef>(
  query: Query,
  args: FunctionArgs<Query>,
): string {
  return JSON.stringify([getFunctionName(query), convexToJson(args)])
}

/** Reports whether the surrounding tree retains idle Convex query subscriptions. */
export function useHasQueryCache(): boolean {
  return useContext(ConvexQueryCacheContext).registry !== null
}

/**
 * Runs reactive Convex queries and retains them in `ConvexQueryCacheProvider`
 * when present, falling back cleanly to uncached subscriptions in isolated tests.
 */
export function useCachedQueries(
  queries: QueryEntries,
): Record<string, unknown> {
  const { registry } = useContext(ConvexQueryCacheContext)

  const queryKeys: Record<string, string> = {}
  for (const [key, { query, args }] of Object.entries(queries)) {
    queryKeys[key] = createQueryKey(query, args)
  }
  const keySignature = JSON.stringify(queryKeys)

  const memoizedQueries = useMemo(
    () => queries,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [keySignature],
  )

  useEffect(() => {
    if (!registry) return
    const ids: string[] = []
    for (const { query, args } of Object.values(memoizedQueries)) {
      const id = nextSubId()
      registry.start(id, createQueryKey(query, args), query, args)
      ids.push(id)
    }
    return () => {
      for (const id of ids) registry.end(id)
    }
  }, [registry, keySignature, memoizedQueries])

  return useQueriesCore(memoizedQueries)
}

/** Runs a reactive Convex query backed by `ConvexQueryCacheProvider` when mounted. */
export function useCachedQuery<Query extends QueryRef>(
  query: Query,
  ...queryArgs: OptionalRestArgsOrSkip<Query>
): FunctionReturnType<Query> | undefined {
  const args = queryArgs[0] ?? {}
  const results = useCachedQueries(
    args === 'skip'
      ? {}
      : { _default: { query, args: args as Record<string, never> } },
  )
  const result = results._default
  if (result instanceof Error) throw result
  return result as FunctionReturnType<Query> | undefined
}
