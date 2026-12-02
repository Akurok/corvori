import { NotificationInboxButton } from '@/components/chat/notifications/notification-inbox'
import { NotificationProvider } from '@/components/chat/notifications/notification-provider'
import TasksPage from '@/components/chat/tasks/tasks-page'
import { Toaster } from '@/components/ui/sonner'
import '@/globals.css'
import type { Id } from '@cv/convex/_generated/dataModel'
import { ConvexProvider } from 'convex/react'
import { useSyncExternalStore } from 'react'
import { Link, useLocation } from 'wouter'

import {
  addActivity,
  addApproval,
  addQuestion,
  expireRequests,
  notificationControls,
  notificationsClient,
} from './notifications-client'

/** Exercises notification controls with observable pending and failure states. */
export function NotificationsFixture() {
  const [path, navigate] = useLocation()
  const mutations = useSyncExternalStore(
    notificationControls.subscribe,
    notificationControls.snapshot,
  )
  return (
    <ConvexProvider client={notificationsClient}>
      <NotificationProvider>
        <main className="flex h-screen flex-wrap content-end items-end gap-4 p-8">
          <button onClick={() => addApproval()}>Notify shell</button>
          <button onClick={() => addApproval(true)}>Notify file</button>
          <button onClick={() => addApproval(false, 'other-chat')}>
            Notify other session
          </button>
          <button onClick={() => addActivity()}>Notify activity</button>
          <button
            onClick={() =>
              addActivity('removed-run' as Id<'scheduledTaskRuns'>)
            }
          >
            Notify removed run
          </button>
          <Link href="/?fixture=notifications">Start page</Link>
          <button
            onClick={() => navigate('/?fixture=notifications&id=approval-chat')}
          >
            View approval session
          </button>
          <button
            onClick={() => navigate('/?fixture=notifications&id=other-chat')}
          >
            View other session
          </button>
          <button onClick={notificationControls.settle}>
            Resolve elsewhere
          </button>
          <button onClick={notificationControls.failNext}>
            Fail next approval
          </button>
          <button onClick={notificationControls.release}>
            Complete response
          </button>
          <button onClick={addQuestion}>Notify question</button>
          <button onClick={expireRequests}>Expire requests</button>
          <button
            onClick={() => {
              for (let index = 0; index < 30; index++) addApproval()
            }}
          >
            Notify thirty
          </button>
          <button onClick={notificationControls.settleNewest}>
            Resolve newest
          </button>
          <NotificationInboxButton />
          <output aria-label="Approval mutations" className="sr-only">
            {mutations}
          </output>
        </main>
        {path.startsWith('/tasks/') && <TasksPage />}
        <Toaster />
      </NotificationProvider>
    </ConvexProvider>
  )
}
