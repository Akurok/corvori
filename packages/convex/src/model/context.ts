let tokenizer: ReturnType<typeof loadTokenizer> | undefined

function getTokenizer() {
  return (tokenizer ??= loadTokenizer())
}

async function loadTokenizer() {
  const [{ Tiktoken }, { default: cl100k_base }] = await Promise.all([
    import('js-tiktoken/lite'),
    import('js-tiktoken/ranks/cl100k_base'),
  ])
  return new Tiktoken(cl100k_base)
}

export async function estimateTokens(text: string): Promise<number> {
  if (!text) return 0
  return (await getTokenizer()).encode(text, [], []).length
}

/** Retains the most recent text within the approximate token budget. */
export async function tailTokens(text: string, limit: number): Promise<string> {
  return sliceTokens(text, limit, 'tail')
}

/** Retains the first text within the approximate token budget. */
export async function headTokens(text: string, limit: number): Promise<string> {
  return sliceTokens(text, limit, 'head')
}

async function sliceTokens(text: string, limit: number, direction: 'head' | 'tail') {
  if (limit <= 0) return ''
  const tokenizer = await getTokenizer()
  const tokens = tokenizer.encode(text, [], [])
  if (tokens.length <= limit) return text
  return direction === 'head'
    ? tokenizer.decode(tokens.slice(0, limit)).replace(/\uFFFD+$/, '')
    : tokenizer.decode(tokens.slice(-limit)).replace(/^\uFFFD+/, '')
}
