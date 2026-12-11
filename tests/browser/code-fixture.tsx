import { CollapsibleBlock } from '@/components/chat/messages/collapsible-block'
import { Code } from '@/components/ui/code'
import '@/globals.css'

const suffix = ' '.repeat(2) + 'long expression + '.repeat(25)
const code = Array.from(
  { length: 12 },
  (_, index) => `const value${index} = "unchanged";${suffix}`,
).join('\n')
const tallCode = Array.from(
  { length: 60 },
  (_, index) => `const row${index} = ${index};`,
).join('\n')
const singleLineCode = `const single = "${'long_value_'.repeat(30)}";`
const diff =
  `--- file.ts\n+++ file.ts\n@@ -1,12 +1,12 @@\n-const theme = "dark";${suffix}\n+const theme = "light";${suffix}\n${
    code
      .split('\n')
      .slice(1)
      .map((line) => ` ${line}`)
      .join('\n')
  }\n+short\n`

export function CodeFixture() {
  const highlighting = new URLSearchParams(location.search).get('highlighting') !== 'off'
  return (
    <main className='mx-auto w-90 max-w-full space-y-4 p-4 pb-160'>
      <Code
        data-testid='numbered'
        text={code}
        lineNumbers
        highlighting={highlighting}
        noCopyButton
        hugParent
        innerClassName='max-h-40'
      />
      <Code
        data-testid='diff'
        text={diff}
        diff
        highlighting={highlighting}
        noCopyButton
        hugParent
        innerClassName='max-h-40'
      />
      <Code
        data-testid='wrapped'
        text={code}
        lineNumbers
        wordWrap
        highlighting={highlighting}
        noCopyButton
        hugParent
        innerClassName='max-h-40'
      />
      <Code
        data-testid='wrapped-diff'
        text={diff}
        diff
        wordWrap
        highlighting={highlighting}
        noCopyButton
        hugParent
        innerClassName='max-h-40'
      />
      <Code
        data-testid='scrollable-copy'
        text={code}
        highlighting={highlighting}
        hugParent
        innerClassName='max-h-40'
      />
      <Code
        data-testid='single-line-copy'
        text={singleLineCode}
        highlighting={highlighting}
        hugParent
        className='min-h-0 rounded-md'
        innerClassName='rounded-md p-3 text-xs'
      />
      <CollapsibleBlock
        data-testid='nested-collapsible'
        label='Executed tools'
        defaultOpen
        surface='inset-row'
        dense
      >
        <Code
          data-testid='nested-sticky-copy'
          text={tallCode}
          highlighting={highlighting}
          hugParent
          className='min-h-0 rounded-md'
          innerClassName='bg-m3-surface-container rounded-md p-3 text-xs'
        />
      </CollapsibleBlock>
    </main>
  )
}
