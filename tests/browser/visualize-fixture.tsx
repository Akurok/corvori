import { PartsRenderer } from '@/components/chat/messages/parts-renderer'
import type { ToolUIPart, UIMessage } from 'ai'
import { useState } from 'react'

const input = {
  title: 'Package imports',
  html: `<button id="client">Client</button> <button id="core">Core</button>
    <svg viewBox="0 0 280 96" width="100%" role="img" aria-label="Client imports Core and Convex. Core references Convex types.">
      <g fill="currentColor" text-anchor="middle">
        <text x="40" y="52">Client</text>
        <text x="225" y="24">Core</text>
        <text x="225" y="88">Convex</text>
      </g>
      <g fill="none" stroke="var(--muted-foreground)" stroke-linecap="round">
        <path id="client-edge" d="M66 44 L195 19 M188 16 L195 19 L190 25 M66 52 L195 81 M190 75 L195 81 L188 84"/>
        <path id="core-edge" d="M225 32 V66 M220 60 L225 66 L230 60"/>
      </g>
    </svg>
    <output>Client imports Core and Convex</output>
    <script>
      function select(id, label) {
        for (const button of document.querySelectorAll('button')) {
          const active = button.id === id;
          button.setAttribute('aria-pressed', String(active));
          const edge = document.getElementById(button.id + '-edge');
          edge.style.stroke = active ? 'var(--primary)' : '';
          edge.style.strokeWidth = active ? '2' : '1';
        }
        document.querySelector('output').textContent = label;
      }
      client.onclick = () => select('client', 'Client imports Core and Convex');
      core.onclick = () => select('core', 'Core references Convex types');
      client.click();
    </script>`,
}

function part(toolCallId: string): ToolUIPart {
  return {
    type: 'tool-visualize',
    toolCallId,
    input,
    state: 'output-available',
    output: { published: true },
  }
}

export function VisualizeFixture() {
  const [next, setNext] = useState(false)
  const [ready, setReady] = useState(false)
  const first = part('first')
  const pending: ToolUIPart = {
    type: 'tool-visualize',
    toolCallId: 'first',
    state: 'input-available',
    input,
  }
  const message: UIMessage = {
    id: 'reply',
    role: 'assistant',
    parts: next ? [first, part('second')] : [ready ? first : pending],
  }
  return (
    <main>
      <button onClick={() => setReady(true)}>Finish call</button>
      <button onClick={() => setNext(true)}>Append next result</button>
      <PartsRenderer message={message} />
    </main>
  )
}
