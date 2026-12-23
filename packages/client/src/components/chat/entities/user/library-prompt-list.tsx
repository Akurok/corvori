import { PromptEditor } from '@/components/chat/prompts'
import {
  ConfirmDialog,
  RippleButton,
  SearchableList,
  TooltipButton,
} from '@/components/ui'
import { useAccountId } from '@/hooks/account-scope'
import { usePromptClipboard } from '@/hooks/chat/prompt-clipboard'
import { useLibraryPromptEditorView } from '@/hooks/chat/prompt-editor'
import { newPrompt } from '@/lib/chat'
import type { Prompt } from '@/lib/chat'
import { getEditorDraft, promptDraftKey } from '@/lib/chat/editor-draft-store'
import {
  ClipboardPasteIcon,
  CopyIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon as Trash2Icon,
} from '@/components/ui/icons'
import { useMemo, useState } from 'react'

import type { LibraryPrompt } from './settings-schema'

type LibraryPromptListProps = {
  prompts: LibraryPrompt[]
  onChange: (prompts: LibraryPrompt[]) => void
}

/** Rebuilds a prompt from its local draft. */
function restoreFromDraft(userId: string, id: string): LibraryPrompt | null {
  const saved = getEditorDraft<Partial<Prompt>>(userId, promptDraftKey(id))
  if (!saved) return null
  return {
    ...newPrompt({ name: 'New Prompt' }),
    ...saved,
    id,
  }
}

export function LibraryPromptList({
  prompts,
  onChange,
}: LibraryPromptListProps) {
  const userId = useAccountId()
  const view = useLibraryPromptEditorView()
  const editingId = view.value ?? null
  const [added, setAdded] = useState<LibraryPrompt | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const { copy, pasteData } = usePromptClipboard()

  const isExisting = prompts.some((p) => p.id === editingId)

  const editing = useMemo<LibraryPrompt | null>(() => {
    if (!editingId) return null
    const stored = prompts.find((p) => p.id === editingId)
    if (stored) return stored
    if (added?.id === editingId) return added
    return restoreFromDraft(userId, editingId)
  }, [userId, editingId, prompts, added])

  function handleAdd() {
    const created = newPrompt({ name: 'New Prompt' })
    setAdded(created)
    view.open(created.id)
  }

  function handleSave(data: Partial<Prompt>) {
    if (!editing) return
    onChange(
      isExisting
        ? prompts.map((p) => (p.id === editing.id ? { ...p, ...data } : p))
        : [{ ...editing, ...data }, ...prompts],
    )
  }

  function handleDelete(id: string) {
    onChange(prompts.filter((p) => p.id !== id))
    setDeleteId(null)
  }

  function handlePaste() {
    if (!pasteData) return
    onChange([newPrompt(pasteData), ...prompts])
  }

  return (
    <>
      <SearchableList<LibraryPrompt>
        items={prompts}
        keys={(p) => p.id}
        fields={['name', 'content']}
        pageSize={10}
        searchPlaceholder="Search prompts…"
        actions={
          <div className="flex items-center gap-1">
            <RippleButton
              size="sm"
              variant="input"
              disabled={!pasteData}
              onClick={handlePaste}
            >
              <ClipboardPasteIcon />
              Paste
            </RippleButton>
            <RippleButton size="sm" variant="input" onClick={handleAdd}>
              <PlusIcon />
              Add
            </RippleButton>
          </div>
        }
        empty={() => (
          <div className="text-muted-foreground p-2 text-center text-xs">
            No prompts yet
          </div>
        )}
        className="flex flex-col gap-2"
        itemProps={{ className: 'w-full' }}
        render={(p) => (
          <div className="bg-m3-surface-container-low border-input flex w-full items-center gap-0.5 rounded-full border py-1.5 pr-1.5 pl-5">
            <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
            <span className="text-muted-foreground mr-2 text-xs capitalize">
              {p.role}
            </span>
            <TooltipButton
              tooltip="Copy"
              size="icon"
              variant="stealth"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => copy(p)}
            >
              <CopyIcon />
            </TooltipButton>
            <RippleButton
              size="icon"
              variant="stealth"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => view.open(p.id)}
            >
              <PencilIcon />
            </RippleButton>
            <RippleButton
              size="icon"
              variant="stealth"
              className="text-muted-foreground hover:text-destructive"
              onClick={() => setDeleteId(p.id)}
            >
              <Trash2Icon />
            </RippleButton>
          </div>
        )}
      />
      {editing && (
        <PromptEditor
          key={editing.id}
          prompt={editing}
          open
          onOpenChange={(o) => !o && view.close()}
          onSave={handleSave}
          title={isExisting ? 'Edit Prompt' : 'New Prompt'}
        />
      )}
      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(v) => !v && setDeleteId(null)}
        title="Delete prompt?"
        description="Agents using this prompt will lose it. This cannot be undone."
        confirmText="Delete"
        variant="destructive"
        onConfirm={() => deleteId && handleDelete(deleteId)}
      />
    </>
  )
}
