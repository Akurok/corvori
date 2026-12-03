export const navigationTask = {
  _id: 'navigation-task',
  agentId: 'agent-0',
  agentName: 'Agent 0',
  modelId: 'fixture-model',
  reasoningEffort: 'medium',
  title: 'Review inbox',
  prompt: 'Summarize unread messages.',
  state: 'active',
  schedule: {
    startDate: '2026-01-01',
    time: '09:00',
    zone: 'UTC',
    repeat: { kind: 'daily', every: 1 },
  },
}

export const navigationRun = {
  _id: 'navigation-run',
  sessionId: 'run-session',
  status: 'succeeded',
  agentName: 'Agent 0',
  trigger: 'manual',
  startedAt: Date.UTC(2026, 0, 1, 9),
  zone: 'UTC',
  prompt: navigationTask.prompt,
}

export const navigationTaskPath = '/tasks/' + navigationTask._id
