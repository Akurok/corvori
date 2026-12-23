import { ConfirmDialog, Dialog, LoadingOverlay, SettingsDialogTitle, SettingsFooter, SettingsSwitchButton, SettingsTabs } from '@/components/ui'
import { ActivityIcon, BookOpenIcon, BotIcon, PaletteIcon, SettingsIcon, ToolboxIcon, UserIcon, WrenchIcon } from '@/components/ui/icons'
import { getFontFamily } from '@/fonts'
import { useAccountId } from '@/hooks/account-scope'
import { useAccountSecurity } from '@/hooks/account-security'
import { useMcpServers, useModelProviders, usePromptItems, useReminderItems, useSettings } from '@/hooks/chat'
import { useOpenAgentEditor } from '@/hooks/chat/agent-editor'
import { useFormDraft } from '@/hooks/chat/form-draft'
import { useSettingsSave } from '@/hooks/chat/settings-save'
import { useUserSettingsPersistence } from '@/hooks/chat/user-settings-persistence'
import { useScopedTheme } from '@/hooks/theme'
import { useView, useViewCloseGuard } from '@/hooks/view'
import { USER_SETTINGS_DRAFT_KEY } from '@/lib/chat/editor-draft-store'
import { lazyWithPrefetch } from '@/lib/lazy'
import { getSettingsOverride } from '@/lib/settings-override'
import { cn, isDesktop } from '@/lib/utils'
import { ThemeScope } from '@/providers/theme-scope'
import { api } from '@cv/convex/_generated/api'
import { useQuery } from 'convex/react'
import { type ComponentType, type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { GeneralSettings } from './general-settings'

import { prefetchAgentSettingsDialog } from '../agent/agent-settings'
import { AccountLogoutConfirmation, AccountSecurityForm, AccountSecuritySettings } from './account-security-settings'
import { ProfileSettings } from './profile-settings'
import type { SettingsFormValues } from './settings-schema'
import { defaultSettingsValues, loadedSettingsValues, withoutSecrets } from './user-settings-values'
import { USER_SETTINGS_DEFAULT_TAB, USER_SETTINGS_VIEW } from './user-settings-view'

const AppearanceSettings = lazyWithPrefetch(() =>
  import('./appearance-settings').then((mod) => ({ default: mod.AppearanceSettings }))
)
const BehaviorSettings = lazyWithPrefetch(() =>
  import('./behavior-settings').then((mod) => ({ default: mod.BehaviorSettings }))
)
const ModelSettings = lazyWithPrefetch(() =>
  import('./model-settings').then((mod) => ({ default: mod.ModelSettings }))
)
const SkillLibrary = lazyWithPrefetch(() =>
  import('@/components/chat/skills/skill-library').then((mod) => ({
    default: mod.SkillLibrary,
  }))
)
const ToolkitSettings = lazyWithPrefetch(() =>
  import('@/components/chat/toolkits/toolkit-settings').then((mod) => ({
    default: mod.ToolkitSettings,
  }))
)
const ToolsSettings = lazyWithPrefetch(() =>
  import('./tools-settings').then((mod) => ({ default: mod.ToolsSettings }))
)

type UserSettingsTab = {
  value: string
  label: string
  icon: ComponentType
  prefetch?: () => void
}

const USER_SETTINGS_TABS: UserSettingsTab[] = [
  ...(isDesktop ? [{ value: 'general', label: 'General', icon: SettingsIcon }] : []),
  { value: 'user', label: 'Account', icon: UserIcon },
  {
    value: 'behavior',
    label: 'Behavior',
    icon: ActivityIcon,
    prefetch: BehaviorSettings.prefetch,
  },
  { value: 'models', label: 'Models', icon: BotIcon, prefetch: ModelSettings.prefetch },
  {
    value: 'skills',
    label: 'Skills',
    icon: BookOpenIcon,
    prefetch: SkillLibrary.prefetch,
  },
  { value: 'tools', label: 'Tools', icon: WrenchIcon, prefetch: ToolsSettings.prefetch },
  {
    value: 'toolkits',
    label: 'Toolkits',
    icon: ToolboxIcon,
    prefetch: ToolkitSettings.prefetch,
  },
  {
    value: 'appearance',
    label: 'Appearance',
    icon: PaletteIcon,
    prefetch: AppearanceSettings.prefetch,
  },
]

export function ChatSettingsDialog() {
  const userId = useAccountId()
  const view = useView(USER_SETTINGS_VIEW)
  const open = view.active
  const openAgentEditor = useOpenAgentEditor(USER_SETTINGS_VIEW)
  const [switchPending, setSwitchPending] = useState(false)

  const activeTab = USER_SETTINGS_TABS.find(tab => tab.value === view.value)?.value
    ?? USER_SETTINGS_DEFAULT_TAB
  const activeTabLabel = USER_SETTINGS_TABS.find((tab) => tab.value === activeTab)?.label

  const settings = useSettings()
  const providerIds = useQuery(api.models.providerIds)
  const providers = useModelProviders()
  const mcpServers = useMcpServers()
  const libraryPrompts = usePromptItems('library')
  const libraryReminders = useReminderItems('library')
  const compactionPrompts = usePromptItems('compaction')
  const impersonationPrompts = usePromptItems('impersonation')

  const [pendingAvatar, setPendingAvatar] = useState<File | null>(null)
  const [avatarCleared, setAvatarCleared] = useState(false)

  function handleStageAvatar(file: File | null) {
    setPendingAvatar(file)
    if (file) setAvatarCleared(false)
  }

  const form = useForm<SettingsFormValues>({
    defaultValues: defaultSettingsValues(),
  })

  const draft = useFormDraft(
    USER_SETTINGS_DRAFT_KEY,
    form,
    'your settings',
    withoutSecrets,
  )

  // Initialize after settings load, so staged profile fields are not reset
  // to empty mid-edit.
  const initialized = useRef(false)

  useEffect(() => {
    if (!open) {
      initialized.current = false
      return
    }
    // Every source needs to be available since the form owns the whole payload
    if (initialized.current || !settings || !providers || !mcpServers) return

    draft.sync(
      loadedSettingsValues({
        settings,
        providers,
        mcpServers,
        libraryPrompts,
        libraryReminders,
        compactionPrompts,
        impersonationPrompts,
        override: getSettingsOverride(userId),
      }),
    )
    initialized.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings, providers, mcpServers])

  // Appearance is previewed inside the dialog, while its tab is open
  const previewing = open && activeTab === 'appearance'
  const previewColor = useWatch({
    control: form.control,
    name: 'themeColor',
  })
  const previewMode = useWatch({
    control: form.control,
    name: 'themeMode',
  })
  const overrideFonts = useWatch({
    control: form.control,
    name: 'override.fonts.enabled',
  })
  const syncedUiFont = useWatch({
    control: form.control,
    name: 'uiFont',
  })
  const localUiFont = useWatch({
    control: form.control,
    name: 'override.fonts.uiFont',
  })
  const previewUiFont = overrideFonts ? localUiFont : syncedUiFont

  const themeScope = useScopedTheme(
    previewing ? previewColor : null,
    previewing ? previewMode : null,
  )
  const fontScope = useMemo<CSSProperties | undefined>(
    () =>
      previewing && previewUiFont
        ? ({ '--font-sans': getFontFamily(previewUiFont) } as CSSProperties)
        : undefined,
    [previewing, previewUiFont],
  )

  const isDirty = form.formState.isDirty || pendingAvatar !== null || avatarCleared

  function discard() {
    form.reset()
    draft.clear()
    setPendingAvatar(null)
    setAvatarCleared(false)
  }

  // Back must not silently drop unsaved settings
  const closeGuard = useViewCloseGuard(USER_SETTINGS_VIEW, {
    isDirty,
    onDiscard: discard,
  })

  const persist = useUserSettingsPersistence({
    pendingAvatar,
    avatarCleared,
    setPendingAvatar,
    setAvatarCleared,
    form,
    draft,
  })

  const closeView = () => closeGuard.allow(view.close)
  const { saving, apply, save } = useSettingsSave(form, persist, closeView)
  const security = useAccountSecurity({
    active: open && activeTab === 'user',
    settingsBusy: saving,
    hasUnsavedSettings: isDirty,
    onLoggedOut: () => {
      discard()
      closeView()
    },
  })

  function handleOpenChange(next: boolean) {
    if (next) {
      view.open(USER_SETTINGS_DEFAULT_TAB)
      return
    }
    if (isDirty || saving || security.pending) return
    view.close()
  }

  function handleClose() {
    if (security.pending) return
    closeView()
  }

  function handleDiscard() {
    discard()
    handleClose()
  }

  function handleApply(event: React.SubmitEvent<HTMLFormElement>) {
    if (security.pending) {
      event.preventDefault()
      return
    }
    void apply(event)
  }

  function switchToAgents() {
    if (isDirty) setSwitchPending(true)
    else openAgentEditor()
  }

  function discardAndSwitch() {
    discard()
    closeGuard.allow(openAgentEditor)
  }

  async function saveAndSwitch() {
    if (await apply()) closeGuard.allow(openAgentEditor)
  }

  if (!settings) return null

  return (
    <Dialog open={open} animateOnMount onOpenChange={handleOpenChange}>
      <ThemeScope className={themeScope}>
        <Dialog.Content
          showCloseButton={false}
          style={fontScope}
          className={cn(
            'flex h-[min(95svh,900px)] max-w-3xl flex-col gap-0 p-0',
            themeScope,
          )}
        >
          <LoadingOverlay
            show={saving || security.pending}
            className='bg-background/40 rounded-lg backdrop-blur-none'
          />

          <form className='flex min-h-0 flex-1 flex-col' onSubmit={handleApply}>
            <Dialog.Header className='px-6 py-4'>
              <SettingsDialogTitle
                section={activeTabLabel}
                action={
                  <SettingsSwitchButton
                    target='agent'
                    disabled={saving || security.pending}
                    onPrefetch={prefetchAgentSettingsDialog}
                    onClick={switchToAgents}
                  />
                }
              >
                Settings
              </SettingsDialogTitle>
            </Dialog.Header>
            <SettingsTabs
              value={activeTab}
              onValueChange={(tab: string) => {
                if (!security.pending) view.setValue(tab)
              }}
              className='border-border min-h-0 flex-1 border-t'
            >
              <SettingsTabs.List className='border-border'>
                {USER_SETTINGS_TABS.map(({ value, label, icon: Icon, prefetch }) => (
                  <SettingsTabs.Trigger
                    key={value}
                    value={value}
                    icon={<Icon />}
                    onPrefetch={prefetch}
                    aria-label={label}
                  >
                    {label}
                  </SettingsTabs.Trigger>
                ))}
              </SettingsTabs.List>

              {window.corvori && (
                <SettingsTabs.Content value='general'>
                  <GeneralSettings dirty={isDirty || saving || security.pending} />
                </SettingsTabs.Content>
              )}

              <SettingsTabs.Content value='user'>
                <ProfileSettings
                  control={form.control}
                  avatarId={settings.avatarId}
                  pendingAvatar={pendingAvatar}
                  avatarCleared={avatarCleared}
                  onStageAvatar={handleStageAvatar}
                  onClearAvatar={() => setAvatarCleared(true)}
                />
                <AccountSecuritySettings security={security} />
              </SettingsTabs.Content>

              <SettingsTabs.Content value='behavior'>
                <BehaviorSettings control={form.control} />
              </SettingsTabs.Content>

              <SettingsTabs.Content value='toolkits'>
                <ToolkitSettings />
              </SettingsTabs.Content>
              <SettingsTabs.Content value='appearance'>
                <AppearanceSettings
                  control={form.control}
                  setValue={form.setValue}
                />
              </SettingsTabs.Content>

              <SettingsTabs.Content value='models'>
                <ModelSettings providers={providerIds} form={form} />
              </SettingsTabs.Content>

              <SettingsTabs.Content
                value='skills'
                className='flex min-h-0 min-w-0 flex-col overflow-hidden'
              >
                <SkillLibrary />
              </SettingsTabs.Content>

              <SettingsTabs.Content value='tools'>
                <ToolsSettings control={form.control} />
              </SettingsTabs.Content>
            </SettingsTabs>

            <SettingsFooter
              isDirty={isDirty}
              busy={saving || security.pending}
              onClose={handleClose}
              onDiscard={handleDiscard}
              onSave={save}
            />
          </form>
          <AccountSecurityForm security={security} />
        </Dialog.Content>
      </ThemeScope>

      <ConfirmDialog
        open={switchPending || closeGuard.pending}
        onOpenChange={(o) => {
          if (o) return
          setSwitchPending(false)
          closeGuard.cancel()
        }}
        variant='destructive'
        title={switchPending ? 'Save changes before switching?' : 'Discard changes?'}
        description={switchPending
          ? 'You have unsaved changes to your settings.'
          : 'Your unsaved changes will be lost.'}
        confirmText='Discard'
        cancelText='Keep editing'
        onConfirm={switchPending ? discardAndSwitch : closeGuard.confirm}
        extraAction={switchPending
          ? {
            text: 'Save',
            variant: 'primary',
            onConfirm: saveAndSwitch,
          }
          : undefined}
      />
      <AccountLogoutConfirmation security={security} />
    </Dialog>
  )
}
