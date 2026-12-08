import { buildWorkspaceNoteContent } from '@cv/convex/model/stream/workspaceContext'
import { expect, test } from 'bun:test'

const home = {
  ownerId: 'owner',
  agentId: 'agent',
  path: '/home/agent',
  revision: 0,
}
const project = {
  workspaceId: 'repo',
  label: 'Repo',
  path: '/srv/project',
}

test('a bound workspace lists each linked source and each available scheme once', () => {
  const note = buildWorkspaceNoteContent({
    ...project,
    agentHome: home,
    sources: [
      { id: 'library', path: '/srv/library', label: 'Library' },
      { id: 'project', path: project.path, label: project.label },
      { id: 'duplicate', path: '/srv/library', label: 'Duplicate' },
    ],
  })
  expect(note.match(/(?:agent|session|workspace):\/\//g)).toEqual([
    'agent://',
    'session://',
    'workspace://',
  ])
  expect(note.split('\n').slice(2)).toEqual([
    'Linked source directories for "Repo"',
    '- Primary source (`workspace://`) — /srv/project',
    '- /srv/library',
  ])
})

test('a subagent gets its reserved path relative to the session root', () => {
  const note = buildWorkspaceNoteContent(undefined, 'review')
  expect(note).toContain('`tasks/review/` under the session root')
})
