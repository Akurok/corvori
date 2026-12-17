import { parseModelReference } from '@cv/core/model-reference'

const publishers = new Map([
  ['openai', 'openai'],
  ['anthropic', 'anthropic'],
  ['deepseek', 'deepseek'],
  ['qwen', 'qwen'],
  ['moonshotai', 'moonshot'],
  ['moonshot', 'moonshot'],
  ['nvidia', 'nvidia'],
  ['z-ai', 'zai'],
  ['z.ai', 'zai'],
  ['zai', 'zai'],
  ['zai-org', 'zai'],
  ['zhipuai', 'zai'],
  ['thudm', 'zai'],
  ['minimax', 'minimax'],
  ['minimaxai', 'minimax'],
] as const)

const families = [
  ['openai', /^(?:gpt[-_ ]+(?:\d|oss\b)|chatgpt\b|o[134](?:$|[-_ :]))/],
  ['anthropic', /^claude(?:$|[-_ :\d])/],
  ['deepseek', /^deepseek(?:$|[-_ :\d])/],
  ['qwen', /^(?:qwen(?:$|[-_ :\d])|qwq(?:$|[-_ :]))/],
  ['moonshot', /^(?:kimi|moonshot)(?:$|[-_ :\d])/],
  ['gemini', /^(?:gemini|gemma)(?:$|[-_ :\d])/],
  ['nvidia', /^(?:nvidia|(?:llama[-_ ]\d+(?:\.\d+)?[-_ ])?nemotron)(?:$|[-_ :\d])/],
  ['zai', /^(?:z[.-]?ai|zhipu(?:ai)?|(?:chat)?glm)(?:$|[-_ :\d])/],
  ['minimax', /^(?:minimax(?:$|[-_ :\d])|abab\d)/],
] as const

export type ModelBrand = (typeof families)[number][0]

function matchBrand(value: string): ModelBrand | undefined {
  const parts = value.trim().toLowerCase().split('/')
  const namespace = parts.slice(0, -1)
  for (const [publisher, brand] of publishers) {
    if (namespace.includes(publisher)) return brand
  }
  const name = parts.at(-1)?.trim() ?? ''
  return families.find(([, pattern]) => pattern.test(name))?.[0]
}

/** Uses the model's identity even when a gateway serves it or the user renames it. */
export function modelBrand(reference: string, label?: string): ModelBrand | undefined {
  return matchBrand(parseModelReference(reference).modelId) ?? (label
    ? matchBrand(label)
    : undefined)
}
