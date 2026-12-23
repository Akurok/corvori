import { AuthGate } from '@/components/auth/auth-gate'
import { ProfileGate } from '@/components/auth/profile-gate'
import { Chat } from '@/components/chat/chat'
import { NotificationProvider } from '@/components/chat/notifications/notification-provider'
import { DesktopPromptHost } from '@/components/desktop-prompt-host'
import { NavigationRouter } from '@/components/navigation-router'
import { LightboxProvider } from '@/components/ui/lightbox'
import { Toaster } from '@/components/ui/sonner'
import { AttachmentUrlProvider, AvatarUrlProvider } from '@/hooks/chat'
import { ComposerPickerPreload } from '@/hooks/chat/picker-data'
import { FontProvider } from '@/providers/font'
import { Route, Switch } from 'wouter'

function AppRoutes() {
  return (
    <Switch>
      <Route path='/*' component={ChatApp} />
    </Switch>
  )
}

function ChatApp() {
  return (
    <>
      <AvatarUrlProvider />
      <AttachmentUrlProvider />
      <NotificationProvider>
        <Chat />
      </NotificationProvider>
    </>
  )
}

export default function App() {
  return (
    <LightboxProvider>
      <Toaster />
      <DesktopPromptHost />
      <AuthGate>
        {(subject) => (
          <ProfileGate key={subject} subject={subject}>
            <ComposerPickerPreload />
            <FontProvider>
              <NavigationRouter>
                <AppRoutes />
              </NavigationRouter>
            </FontProvider>
          </ProfileGate>
        )}
      </AuthGate>
    </LightboxProvider>
  )
}
