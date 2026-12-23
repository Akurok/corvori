import { desktopPlatform } from '@/lib/desktop-titlebar'
import { useBreakpoint } from './breakpoint'

export function useNavPadding() {
  const mobile = useBreakpoint('lg')
  // Transcript padding and scroll anchors both use spacing units.
  if (desktopPlatform) return 14
  return getNavPaddingPx(mobile ? 5 : 2)
}

export function getNavPaddingPx(topPadding: number): number {
  const spacingPx = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--spacing'),
  ) * 16 || 4
  return topPadding * spacingPx
}
