export function sessionPath(sessionId: string) {
  return `/?id=${encodeURIComponent(sessionId)}`
}

export function startPath(folderId?: string | null) {
  return folderId ? `/?folder=${encodeURIComponent(folderId)}` : '/'
}

export function taskPath(taskId: string) {
  return `/tasks/${encodeURIComponent(taskId)}`
}

export function isTasksPath(path: string) {
  return path === '/tasks' || path.startsWith('/tasks/')
}

export function isDocumentsPath(path: string) {
  return path === '/documents' || path.startsWith('/documents/')
}
