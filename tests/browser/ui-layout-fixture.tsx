import { CollapsibleBlock } from '@/components/chat/messages/collapsible-block'
import { MessageListContext } from '@/components/chat/messages/message-list/message-list-context'
import { AnimatedToolbar } from '@/components/ui/animated-toolbar'
import '@/globals.css'
import { useEffect, useRef, useState } from 'react'

function ToolbarExample() {
  const [visible, setVisible] = useState(false)
  return (
    <AnimatedToolbar data-testid='example-toolbar'>
      <button onClick={() => setVisible((value) => !value)}>
        Toggle extra action
      </button>
      <AnimatedToolbar.Item visible={visible}>
        <button className='w-24 shrink-0'>Extra action</button>
      </AnimatedToolbar.Item>
      <button>Last action</button>
    </AnimatedToolbar>
  )
}

export function UiLayoutFixture() {
  const [streaming, setStreaming] = useState(false)
  const [lines, setLines] = useState(20)
  const scrollRef = useRef<HTMLElement | null>(document.documentElement)

  useEffect(() => {
    if (!streaming) return
    const interval = setInterval(() => setLines((value) => value + 1), 40)
    return () => clearInterval(interval)
  }, [streaming])

  return (
    <main className='bg-background text-foreground min-h-screen'>
      <ToolbarExample />
      <button onClick={() => setStreaming((value) => !value)}>
        Stream {streaming ? 'on' : 'off'}
      </button>
      <div style={{ height: 'calc(100vh - 240px)' }}>Transcript</div>
      <MessageListContext.Provider
        value={{
          scrollRef,
          bottomPadding: 80,
          topPadding: 12,
          releaseFollow: () => {},
          resumeFollow: () => {},
          onLayoutChange: () => {},
        }}
      >
        <CollapsibleBlock label='Thinking'>
          <div>
            {Array.from({ length: lines }, (_, index) => (
              <p key={index} className='h-8'>
                Reasoning line {index + 1}
              </p>
            ))}
          </div>
        </CollapsibleBlock>
      </MessageListContext.Provider>
      <div style={{ height: 80 }} />
    </main>
  )
}
