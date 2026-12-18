import { Label, RippleButton } from '@/components/ui'
import { PlusIcon } from '@/components/ui/icons'

import { ModelRow } from './model-entry'
import type { ProviderOption } from './provider-types'
import type { ModelEntryFormValues } from './settings-schema'

type ProviderModelListProps = {
  catalogOnly?: boolean
  connectionId?: string
  models: ModelEntryFormValues[]
  editorId: string
  defaultReasoning?: ProviderOption['defaultReasoning']
  binaryReasoningParameter?: string
  expandedModelIds: Set<string>
  onAdd: () => void
  onUpdate: (index: number, patch: Partial<ModelEntryFormValues>) => void
  onRemove: (index: number) => void
  onExpandedChange: (modelId: string, expanded: boolean) => void
}

export function ProviderModelList({
  catalogOnly,
  connectionId,
  models,
  editorId,
  defaultReasoning,
  binaryReasoningParameter,
  expandedModelIds,
  onAdd,
  onUpdate,
  onRemove,
  onExpandedChange,
}: ProviderModelListProps) {
  return (
    <div className="flex flex-col gap-3">
      <Label className="text-muted-foreground text-sm">Models</Label>
      {!catalogOnly && (
        <RippleButton
          variant="input"
          size="sm"
          className="self-start text-sm"
          onClick={onAdd}
        >
          <PlusIcon />
          Add model
        </RippleButton>
      )}
      {models.length > 0 && (
        <div className="flex flex-col gap-1">
          {models.map((model, idx) => {
            const modelId = model._clientId ?? `${model.id}:${idx}`
            return (
              <ModelRow
                catalogOnly={catalogOnly}
                connectionId={connectionId}
                key={modelId}
                model={model}
                editorId={`${editorId}-${idx}`}
                defaultReasoning={defaultReasoning}
                binaryReasoningParameter={binaryReasoningParameter}
                open={expandedModelIds.has(modelId)}
                onOpenChange={(expanded) => onExpandedChange(modelId, expanded)}
                onChange={(patch) => onUpdate(idx, patch)}
                onRemove={() => onRemove(idx)}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
