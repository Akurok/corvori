const questions = [
  'What do I remember?',
  '¿Qué recuerdo?',
  '我记得什么？',
  'मुझे क्या याद है?',
  'ماذا أتذكر؟',
  '私は何を覚えていますか？',
]

export type CalibrationBasis = {
  query: number[][]
  passage: number[][]
}

function vectorNorm(vector: number[]): number {
  let sum = 0
  for (let i = 0; i < vector.length; i += 1) {
    const value = vector[i]!
    sum += value * value
  }
  if (sum > 0 && Number.isFinite(sum)) return Math.sqrt(sum)
  return Math.hypot(...vector)
}

function subtract(a: number[], b: number[], weight = 1) {
  return a.map((n, i) => n - weight * b[i]!)
}

export function normalized(vector: number[]) {
  const norm = vectorNorm(vector)
  if (!Number.isFinite(norm) || !norm) throw new Error('Invalid embedding')
  const out = new Array<number>(vector.length)
  for (let i = 0; i < vector.length; i += 1) {
    out[i] = vector[i]! / norm
  }
  return out
}

/** Remove projections onto orthogonal reference directions, then restore unit length. */
export function project(vector: number[], basis: number[][]) {
  const out = vector.slice()
  for (const axis of basis) {
    let dot = 0
    for (let i = 0; i < out.length; i += 1) {
      dot += out[i]! * axis[i]!
    }
    for (let i = 0; i < out.length; i += 1) {
      out[i] = out[i]! - dot * axis[i]!
    }
  }
  // Text identical to a reference must not turn into zero or rounding noise.
  return vectorNorm(out) < 1e-6 ? normalized(vector) : normalized(out)
}

type Encode = (kind: 'query' | 'passage', text: string) => Promise<number[]>

/** Reduce similarity from shared language and first-person phrasing. */
export async function referenceDirections(
  encode: Encode,
  checkAborted?: () => void,
): Promise<CalibrationBasis> {
  checkAborted?.()
  const reference = await encode('query', questions[0]!)
  const basis: number[][] = []
  for (const text of questions.slice(1)) {
    checkAborted?.()
    const direction = subtract(await encode('query', text), reference)
    basis.push(project(direction, basis))
  }
  // The models can use distinct prompts for questions and saved notes.
  checkAborted?.()
  const query = await encode('query', 'What is my personal information?')
  checkAborted?.()
  const passage = await encode('passage', 'My personal information.')
  return {
    query: [...basis, project(query, basis)],
    passage: [...basis, project(passage, basis)],
  }
}
