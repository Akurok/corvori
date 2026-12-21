import { expect, mock, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

// Base UI selects its layout effect at import time. Use the isolated UI suite.
setupReactDom()

test('confirmed lack of support opens an explanation and preserves the saved choice', async () => {
  const { ApprovalModeWidget } = await import('@/components/chat/widgets/mode-widget')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const toggle = mock()
  const render = (unsupported?: string) =>
    act(() =>
      root.render(
        <ApprovalModeWidget mode='ask' unsupported={unsupported} onToggle={toggle} />,
      )
    )
  const button = () => container.querySelector('button')!

  try {
    render('The native sandbox API is absent')
    expect(button().getAttribute('aria-pressed')).toBe('true')
    expect(button().getAttribute('aria-label')).toContain('Sandboxing unavailable')
    await act(async () => button().click())
    const dialog = document.querySelector('[role=dialog]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Unrestricted access is active for this chat')
    expect(dialog?.textContent).toContain('The native sandbox API is absent')
    expect(toggle).not.toHaveBeenCalled()

    await act(async () => dialog?.querySelector('button')?.click())
    render()
    expect(button().getAttribute('aria-pressed')).toBe('false')
    await act(async () => button().click())
    expect(toggle).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
