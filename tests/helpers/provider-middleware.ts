export function captureFetch(bodies: Record<string, unknown>[]) {
  const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return fetch as typeof globalThis.fetch
}

export function captureStreamFetch(bodies: Record<string, unknown>[]) {
  const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response('data: [DONE]\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  return fetch as typeof globalThis.fetch
}

export function captureStreamRequests(
  requests: Array<{ url: string; body: Record<string, unknown> }>,
) {
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    requests.push({
      url,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    })
    const finish = url.endsWith('/responses')
      ? {
        type: 'response.completed',
        response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 1 } },
      }
      : {
        id: 'media-request',
        choices: [{ index: 0, delta: { content: 'Received' }, finish_reason: 'stop' }],
      }
    return new Response(`data: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  return fetch as typeof globalThis.fetch
}

export function captureQwenReasoningFetch(
  bodies: Record<string, unknown>[],
  urls: string[],
) {
  const events = [
    {
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'model-latest',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', reasoning_content: 'because' },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'model-latest',
      choices: [
        { index: 0, delta: { content: 'Answer' }, finish_reason: null },
      ],
    },
    {
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'model-latest',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    },
  ]
  const data = `${
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
  }data: [DONE]\n\n`

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input))
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    // Some compatible gateways omit the standard SSE content type.
    return new Response(data, { status: 200 })
  }
  return fetch as typeof globalThis.fetch
}

export function captureRequest(requests: RequestInit[]) {
  const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(init ?? {})
    return new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return fetch as typeof globalThis.fetch
}
