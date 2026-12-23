import { Input, QuickTooltip, RippleButton } from '@/components/ui'
import { RefreshCwIcon } from '@/components/ui/icons'
import { networkChanged, providerInput } from '@/lib/provider-settings'
import { generateId } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { initialContextWindow, modelMetadata } from '@cv/core/discovered-model'
import type { DiscoveredModel } from '@cv/core/model-discovery'
import { OPENAI_COMPATIBLE_PROVIDER_KEY, providerFeatures } from '@cv/core/provider-registry'
import { useAction, useMutation, useQuery } from 'convex/react'
import Fuse from 'fuse.js'
import { useEffect, useMemo, useRef, useState } from 'react'

import { AccountControls } from './providers/account-controls'
import type { ProviderFormValues } from './settings-schema'

type Props = {
  provider: ProviderFormValues
  onChange: (patch: Partial<ProviderFormValues>) => void
}

export function ProviderDiscovery({ provider, onChange }: Props) {
  const providerId = provider.connectionId as Id<'modelProviders'> | undefined

  const catalog = useQuery(
    api.providers.catalog,
    providerId ? { providerId } : 'skip',
  )
  const previewCatalog = useQuery(
    api.providers.previewCatalog,
    provider.previewId
      ? { previewId: provider.previewId as Id<'discoveryPreviews'> }
      : 'skip',
  )
  const saved = useQuery(
    api.providers.get,
    providerId ? { providerId } : 'skip',
  )

  const discover = useAction(api.actions.providerConnections.discover)
  const preview = useAction(api.actions.providerConnections.preview)
  const details = useAction(api.actions.providerConnections.details)
  const previewDetails = useAction(api.actions.providerConnections.previewDetails) // prettier-ignore

  const ensure = useMutation(api.providers.ensureConnection)

  const creating = useRef<Promise<Id<'modelProviders'>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(50)
  const features = providerFeatures(provider.id, provider.auth)
  const needsBaseURL = provider.id === OPENAI_COMPATIBLE_PROVIDER_KEY
    && !provider.baseURL?.trim()
  const draftNetwork = !saved
    || provider.apiKey !== undefined
    || networkChanged(provider, {
      baseURL: saved.baseURL,
      modelDiscoveryURL: saved.modelDiscoveryURL,
      extraHeaders: saved.extraHeaders,
    })
  const usePreview = !features.accountSignIn && draftNetwork

  const current = useRef(provider)
  useEffect(() => {
    current.current = provider
  }, [provider])

  function ensureConnection() {
    if (providerId) return Promise.resolve(providerId)
    if (!creating.current) {
      creating.current = ensure({
        key: provider.id,
        auth: provider.auth ?? 'apiKey',
        clientId: provider._clientId!,
      })
        .then((id) => {
          onChange({ connectionId: id, configRevision: 0 })
          return id
        })
        .finally(() => {
          creating.current = null
        })
    }
    return creating.current
  }

  async function refresh(manual = true) {
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    const snapshot = current.current

    try {
      if (usePreview) {
        const result = await preview({ ...providerInput(provider), providerId })
        // A request for an old draft cannot replace the current preview
        if (sameNetwork(snapshot, current.current)) {
          onChange({
            previewId: result.previewId,
            models: current.current.models.map((model) => {
              const discovered = result.models.find(
                (row) => row.id === model.id,
              )
              return {
                ...model,
                ...(discovered
                  ? { discovered: modelMetadata(discovered) }
                  : {}),
                available: model.source === 'discovered'
                  ? !!discovered
                  : model.available,
              }
            }),
          })
        }
      } else if (providerId) {
        const result = await discover({ providerId, force: true })
        if (manual && result.error) setFailure(result.error)
      }
    } catch {
      if (manual) {
        setFailure(
          'Model discovery failed. Check the connection settings and retry.',
        )
      }
    } finally {
      setBusy(false)
    }
  }

  const savedCatalog = usePreview ? undefined : catalog
  const source = provider.previewId
    ? previewCatalog?.models
    : savedCatalog?.models
  const choices = useMemo(() => {
    const configured = new Set(provider.models.map((model) => model.id))
    return (source ?? []).filter((model) => !configured.has(model.id))
  }, [source, provider.models])
  const modelSearch = useMemo(
    () => new Fuse(choices, {
      keys: ['label', 'id'],
      threshold: 0.4,
      ignoreLocation: true,
    }),
    [choices],
  )
  const hasChoices = choices.length > 0
  const refreshing = busy || !!savedCatalog?.refreshing
  const query = search.trim()
  const filtered = query
    ? modelSearch.search(query).map(({ item }) => item)
    : choices

  async function enable(model: DiscoveredModel) {
    let enriched = model

    if (features.modelDetails) {
      try {
        enriched = provider.previewId
          ? ((await previewDetails({
            ...providerInput(provider),
            providerId,
            previewId: provider.previewId as Id<'discoveryPreviews'>,
            modelId: model.id,
          })) ?? model)
          : providerId
          ? ((await details({ providerId, modelId: model.id })) ?? model)
          : model
      } catch {
        // Metadata is optional; the model remains selectable
      }
    }

    const latest = current.current
    if (!sameNetwork(provider, latest)) return
    const alreadySelected = latest.models.some((row) => row.id === model.id)
    if (alreadySelected) return

    const models: ProviderFormValues['models'] = [
      ...latest.models,
      {
        id: model.id,
        contextWindow: initialContextWindow(enriched),
        discovered: modelMetadata(enriched),
        source: 'discovered',
        available: true,
        _clientId: generateId(),
      },
    ]
    current.current = { ...latest, models }
    onChange({ models })
  }

  return (
    <div className='flex flex-col gap-2'>
      <AccountControls
        provider={provider.id}
        auth={provider.auth}
        providerId={providerId}
        ensureConnection={ensureConnection}
        onConnected={() => refresh(false)}
      />
      {features.discovery && (
        <>
          <div className='mt-3 flex items-center gap-2'>
            <Input
              type='search'
              aria-label='Search discovered models'
              className='flex-1'
              disabled={!hasChoices}
              value={search}
              placeholder={hasChoices
                ? `Search ${choices.length} discovered models…`
                : 'Search discovered models…'}
              onChange={(event) => {
                setSearch(event.target.value)
                setLimit(50)
              }}
            />
            <QuickTooltip text='Refresh models'>
              <RippleButton
                variant='input'
                size='icon'
                className='size-11'
                aria-label='Refresh models'
                aria-busy={refreshing}
                disabled={refreshing
                  || needsBaseURL
                  || (!providerId && features.accountSignIn)}
                onClick={() => void refresh()}
              >
                <RefreshCwIcon
                  aria-hidden
                  className={refreshing ? 'motion-safe:animate-spin' : undefined}
                />
              </RippleButton>
            </QuickTooltip>
          </div>
          {!!savedCatalog?.refreshedAt && (
            <p className='text-muted-foreground text-xs'>
              Last refreshed: {new Date(savedCatalog.refreshedAt).toLocaleString()}
            </p>
          )}
          {failure && (
            <p role='alert' className='text-destructive text-sm'>
              {failure} Cached models are preserved.
            </p>
          )}
          {hasChoices && filtered.length === 0 && (
            <p className='text-muted-foreground text-xs'>No matching models.</p>
          )}
          {filtered.length > 0 && (
            <>
              <div className='flex max-h-64 flex-wrap gap-1 overflow-auto'>
                {filtered.slice(0, limit).map((model) => (
                  <RippleButton
                    key={model.id}
                    aria-label={`Enable ${model.label ?? model.id}`}
                    variant='surface'
                    size='sm'
                    className='w-fit max-w-full justify-start'
                    onClick={() => void enable(model)}
                  >
                    {model.label ?? model.id}
                  </RippleButton>
                ))}
              </div>
              {filtered.length > limit && (
                <RippleButton
                  size='sm'
                  variant='stealth'
                  onClick={() => setLimit((value) => value + 50)}
                >
                  Load more models
                </RippleButton>
              )}
            </>
          )}
          {!!source && !hasChoices && (
            <p className='text-muted-foreground text-xs'>
              All discovered models are configured, or the provider returned an empty
              catalog.
            </p>
          )}
        </>
      )}
    </div>
  )
}

function sameNetwork(a: ProviderFormValues, b: ProviderFormValues) {
  return (
    a.id === b.id
    && a.auth === b.auth
    && a.apiKey === b.apiKey
    && a.baseURL === b.baseURL
    && a.modelDiscoveryURL === b.modelDiscoveryURL
    && a.extraHeaders === b.extraHeaders
  )
}
