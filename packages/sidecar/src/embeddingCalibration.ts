const questions = [
  'What do I remember?',
  '¿Qué recuerdo?',
  '我记得什么？',
  'मुझे क्या याद है?',
  'ماذا أتذكر؟',
  '私は何を覚えていますか？',
]

function subtract(a: number[], b: number[], weight = 1) {
  return a.map((n, i) => n - weight * b[i])
}

export function normalized(vector: number[]) {
  const norm = Math.hypot(...vector)
  if (!Number.isFinite(norm) || !norm) throw new Error('Invalid embedding')
  return vector.map(n => n / norm)
}

/** Remove projections onto orthogonal reference directions, then restore unit length. */
export function project(vector: number[], basis: number[][]) {
  const original = vector
  for (const axis of basis) {
    const dot = vector.reduce((sum, n, i) => sum + n * axis[i], 0)
    vector = subtract(vector, axis, dot)
  }
  // Text identical to a reference must not turn into zero or rounding noise.
  return Math.hypot(...vector) < 1e-6 ? normalized(original) : normalized(vector)
}

type Encode = (kind: 'query' | 'passage', text: string) => Promise<number[]>

/** Reduce similarity from shared language and first-person phrasing. */
export async function referenceDirections(encode: Encode) {
  const reference = await encode('query', questions[0])
  const basis: number[][] = []
  for (const text of questions.slice(1)) {
    const direction = subtract(await encode('query', text), reference)
    basis.push(project(direction, basis))
  }
  // The models can use distinct prompts for questions and saved notes.
  const query = await encode('query', 'What is my personal information?')
  const passage = await encode('passage', 'My personal information.')
  return {
    query: [...basis, project(query, basis)],
    passage: [...basis, project(passage, basis)],
  }
}
