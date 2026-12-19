import type { ProviderFormValues } from '@/components/chat/entities/user/settings-schema'
import { providerSchema } from '@/components/chat/entities/user/settings-schema'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ModelProviderView } from '@cv/convex/model/provider/connections'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'

export function providerForm(
  connection: ModelProviderView,
): ProviderFormValues {
  return {
    ...connection,
    connectionId: connection._id,
    _clientId: connection.identityKey ?? connection._id,
    models: connection.models.map((model) => ({
      ...model,
      _clientId: `${connection._id}:${model.id}`,
      _savedId: model.id,
      categoryEdit: null,
    })),
  }
}

export function providerInput(value: ProviderFormValues) {
  const parsed = providerSchema.parse(value)
  const models = parsed.models.map(
    ({ _clientId: _, _savedId: _saved, categoryEdit: _categoryEdit, ...model }) => model,
  )
  return {
    key: parsed.id,
    auth: parsed.auth,
    name: parsed.name,
    baseURL: parsed.baseURL ?? '',
    modelDiscoveryURL:
      parsed.id === OPENAI_COMPATIBLE_PROVIDER_KEY
        ? parsed.modelDiscoveryURL ?? ''
        : undefined,
    extraHeaders: parsed.extraHeaders ?? '',
    enabled: parsed.enabled,
    apiKey: parsed.apiKey,
    models,
  }
}

export function providerSaveInput(value: ProviderFormValues) {
  const modelRenames = value.models.flatMap((model) => {
    const from = model._savedId?.trim()
    const to = model.id.trim()
    return from && from !== to ? [{ from, to }] : []
  })
  const modelCategoryEdits = value.models.flatMap(({ id, categoryEdit }) =>
    categoryEdit ? [{ modelId: id.trim(), edit: categoryEdit }] : []
  )
  return {
    ...providerInput(value),
    clientId: value._clientId ?? value.connectionId!,
    providerId: value.connectionId as Id<'modelProviders'> | undefined,
    configRevision: value.configRevision,
    previewId: value.previewId as Id<'discoveryPreviews'> | undefined,
    modelRenames: modelRenames.length ? modelRenames : undefined,
    modelCategoryEdits: modelCategoryEdits.length ? modelCategoryEdits : undefined,
  }
}

export function networkChanged(
  before: ProviderFormValues,
  patch: Partial<ProviderFormValues>,
) {
  const fields = [
    'id',
    'auth',
    'apiKey',
    'baseURL',
    'modelDiscoveryURL',
    'extraHeaders',
  ] as const
  return fields.some(
    (field) => field in patch && (before[field] ?? '') !== (patch[field] ?? ''),
  )
}
