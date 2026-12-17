import type { PickerGroup } from '@/components/chat/sessions/picker/groups'
import { buildRowOffsets, computeVirtualRange, flattenPickerGroups, revealScrollTop, sliceVisibleSections } from '@/components/chat/sessions/picker/virtual-list'
import { describe, expect, test } from 'bun:test'

function makeGroup(id: string, count: number): PickerGroup {
  return {
    id,
    label: id,
    entries: Array.from({ length: count }, (_, index) => ({
      entry: {
        identity: { kind: 'model' as const, ref: `${id}:${index}` },
        label: `${id} model ${index}`,
      },
    })),
  }
}

describe('picker virtual list', () => {
  test('slices large grouped catalogs to a bounded viewport window while preserving sections', () => {
    const groups = [makeGroup('alpha', 20), makeGroup('beta', 80)]
    const rows = flattenPickerGroups(groups)
    expect(rows).toHaveLength(102)

    const offsets = buildRowOffsets(rows, new Map())
    const range = computeVirtualRange(offsets, 900, 320, 100)
    expect(range.end - range.start + 1).toBeLessThan(25)

    const sections = sliceVisibleSections(rows, range)
    expect(sections.length).toBeGreaterThanOrEqual(1)
    expect(sections.every((section) => section.rows.length > 0 || section.header)).toBe(
      true,
    )
    // Slicing mid-group keeps rows inside their owning section without duplicating headers.
    const alphaSection = sections.find((section) => section.group.id === 'alpha')
    expect(alphaSection?.header).toBeUndefined()
  })

  test('computes initial reveal scrollTop and respects measured row heights', () => {
    const groups = [makeGroup('router', 60)]
    const rows = flattenPickerGroups(groups)
    const measured = new Map([[rows[1]!.key, 80]])
    const offsets = buildRowOffsets(rows, measured)

    expect(offsets[2]! - offsets[1]!).toBe(80)
    const targetTop = revealScrollTop(offsets, 60, 0, 320)
    expect(targetTop).toBeGreaterThan(2000)

    const range = computeVirtualRange(offsets, targetTop, 320, 120)
    expect(range.start).toBeLessThanOrEqual(60)
    expect(range.end).toBe(60)
  })
})
