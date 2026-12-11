#!/usr/bin/env bun
/** Generate the picker catalog from the installed Hugeicons Free package. */
import * as glyphs from '@hugeicons/core-free-icons'
import { readdirSync, writeFileSync } from 'node:fs'

const packageUrl = import.meta.resolve('@hugeicons/core-free-icons')
const iconFiles = readdirSync(new URL('.', packageUrl)).sort()
const output = new URL('../../packages/client/public/assets/misc/icons-data.json',
  import.meta.url)

function slug(exportName) {
  return exportName
    .replace(/(?:FreeIcons|Icon)$/, '')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z\d])([A-Z])/g, '$1-$2')
    .replace(/([a-zA-Z])(\d+)/g, '$1-$2')
    .toLowerCase()
}

// Individual icon modules provide the picker IDs. Multiple exports can share one glyph.
const namesByGlyph = new Map()
for (const filename of iconFiles) {
  if (!filename.endsWith('Icon.js')) continue
  const exportName = filename.slice(0, -3)
  const glyph = glyphs[exportName]
  if (Array.isArray(glyph) && !namesByGlyph.has(glyph)) {
    namesByGlyph.set(glyph, slug(exportName))
  }
}

const tagsByGlyph = new Map()
for (const [exportName, glyph] of Object.entries(glyphs)) {
  const name = namesByGlyph.get(glyph)
  if (!name) throw new Error(`Missing icon module for ${exportName}`)
  const tag = slug(exportName)
  if (tag === name) continue
  if (!tagsByGlyph.has(glyph)) tagsByGlyph.set(glyph, new Set())
  tagsByGlyph.get(glyph).add(tag)
}

const icons = [...namesByGlyph]
  .map(([icon, name]) => ({
    name,
    tags: [...(tagsByGlyph.get(icon) ?? [])].sort(),
    icon,
  }))
  .sort((a, b) => a.name.localeCompare(b.name, 'en'))

if (icons.length === 0 || new Set(icons.map(({ name }) => name)).size !== icons.length) {
  throw new Error('Expected a non-empty catalog with unique icon names')
}

writeFileSync(output, `[\n${icons.map((icon) => JSON.stringify(icon)).join(',\n')}\n]\n`)
console.log(`Wrote ${icons.length} Hugeicons Free entries`)
