import { navigateInHistory, startNavigationHistory } from '@/lib/navigation'
import { type ReactNode, useLayoutEffect } from 'react'
import { Router } from 'wouter'

export function NavigationRouter({ children }: { children: ReactNode }) {
  useLayoutEffect(startNavigationHistory, [])
  return <Router aroundNav={navigateInHistory}>{children}</Router>
}
