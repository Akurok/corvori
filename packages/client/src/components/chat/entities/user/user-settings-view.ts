import { isDesktop } from '@/lib/utils'

/** `?view=` segment owned by user settings; its value is the active tab. */
export const USER_SETTINGS_VIEW = 'settings'
export const USER_SETTINGS_DEFAULT_TAB = isDesktop ? 'general' : 'user'
