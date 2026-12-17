/// <reference types="bun-types" />
import { createMediaUrlStore } from '@/hooks/chat/media-urls'
import { api } from '@cv/convex/_generated/api'
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupDom } from '~/tests/setup/dom'

setupDom()

let root: Root | null = null

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

function createMockClient() {
  const watchers = new Map<string, {
    ids: string[]
    result: Record<string, { original: string; thumbnail: string }> | undefined
    listeners: Set<() => void>
  }>()
  const queriedIdSets: string[][] = []

  const client = {
    watchQuery: (_query: unknown, args: { ids: string[] }) => {
      const key = JSON.stringify(args.ids)
      queriedIdSets.push([...args.ids])
      let entry = watchers.get(key)
      if (!entry) {
        entry = { ids: [...args.ids], result: undefined, listeners: new Set() }
        watchers.set(key, entry)
      }
      return {
        onUpdate: (listener: () => void) => {
          entry!.listeners.add(listener)
          return () => entry!.listeners.delete(listener)
        },
        localQueryResult: () => entry!.result,
      }
    },
  } as unknown as ConvexReactClient

  function resolve(
    ids: string[],
    result: Record<string, { original: string; thumbnail: string }>,
  ) {
    const entry = watchers.get(JSON.stringify(ids))
    if (!entry) throw new Error(`No watcher for ${JSON.stringify(ids)}`)
    entry.result = result
    entry.listeners.forEach((listener) => listener())
  }

  return { client, queriedIdSets, resolve }
}

describe('createMediaUrlStore', () => {
  test('scopes updates to matching IDs and releases unmounted IDs from queries', async () => {
    const store = createMediaUrlStore(api.avatars.getUrlMap)
    const mock = createMockClient()

    let rendersA = 0
    let rendersB = 0
    const latest: { a: string | null; b: string | null } = { a: null, b: null }

    function ReaderA() {
      rendersA += 1
      latest.a = store.useMediaUrl('a')?.original ?? null
      return null
    }

    function ReaderB() {
      rendersB += 1
      latest.b = store.useMediaUrl('b')?.original ?? null
      return null
    }

    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    async function flushMicrotasks() {
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
    }

    await act(async () => {
      root!.render(
        <ConvexProvider client={mock.client}>
          <store.Provider />
          <ReaderA />
        </ConvexProvider>,
      )
    })
    await flushMicrotasks()

    expect(mock.queriedIdSets.at(-1)).toEqual(['a'])

    await act(async () => {
      mock.resolve(['a'], {
        a: { original: 'https://img/a', thumbnail: 'https://img/a-t' },
      })
    })
    expect(latest.a).toBe('https://img/a')
    const rendersABeforeB = rendersA

    await act(async () => {
      root!.render(
        <ConvexProvider client={mock.client}>
          <store.Provider />
          <ReaderA />
          <ReaderB />
        </ConvexProvider>,
      )
    })
    await flushMicrotasks()

    expect(mock.queriedIdSets.at(-1)).toEqual(['a', 'b'])
    const rendersAAfterMountB = rendersA

    await act(async () => {
      mock.resolve(['a', 'b'], {
        a: { original: 'https://img/a', thumbnail: 'https://img/a-t' },
        b: { original: 'https://img/b', thumbnail: 'https://img/b-t' },
      })
    })
    expect(latest.b).toBe('https://img/b')
    expect(rendersA).toBe(rendersAAfterMountB)
    expect(rendersABeforeB).toBeGreaterThan(0)
    expect(rendersB).toBeGreaterThan(1)

    await act(async () => {
      root!.render(
        <ConvexProvider client={mock.client}>
          <store.Provider />
          <ReaderB />
        </ConvexProvider>,
      )
    })
    await flushMicrotasks()

    expect(mock.queriedIdSets.at(-1)).toEqual(['b'])
  })
})
