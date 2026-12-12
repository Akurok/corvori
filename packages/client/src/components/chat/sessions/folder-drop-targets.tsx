import { TreeDropTargets } from '@/components/ui/tree-drop-targets'
import type { FolderView } from '@cv/convex/model/session/types'
import { useDndContext } from '@dnd-kit/core'

export function FolderDropTargets({ folder }: { folder: FolderView }) {
  const { active } = useDndContext()
  const ownBranch =
    active?.id === folder._id || folder.ancestorIds.includes(String(active?.id))
  return (
    <TreeDropTargets
      id={`folder-zone:${folder._id}`}
      data={{ kind: 'folder-target', folderId: folder._id }}
      disabled={active?.data.current?.kind !== 'folder' || ownBranch}
    />
  )
}
