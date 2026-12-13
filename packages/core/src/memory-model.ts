export const MEMORY_TEXT_LIMIT = 4000
export const MEMORY_QUERY_LIMIT = 8192
export const MEMORY_PAGE_SIZE = 20

export const modelIds = ['harrier', 'granite'] as const
export type ModelId = typeof modelIds[number]

type Artifact = readonly [path: string, bytes: number, sha256: string]

type Profile = {
  label: string
  repository: string
  revision: string
  dtype: 'q4' | 'q8'
  dimensions: number
  output: 'sentence_embedding' | 'last_hidden_state'
  queryPrefix: string
  floor: number
  spread: number
  files: readonly Artifact[]
}

// dprint-ignore
export const memoryModels = {
  harrier: {
    label: 'Microsoft Harrier OSS v1 0.6B',
    repository: 'onnx-community/harrier-oss-v1-0.6b-ONNX',
    revision: 'e4daffa011e666dcd2ff2a3c6c05084090ac314d',
    dtype: 'q4',
    dimensions: 1024,
    // This export already pools the last non-padding token and normalizes.
    output: 'sentence_embedding',
    queryPrefix: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ',
    floor: 0.3511,
    spread: 0.01,
    files: [
      ['config.json', 1530, 'c55e075ac57223f7442ef1755051e9bd212e0d4ff2ed68694037f5a21dba7eeb'],
      ['tokenizer_config.json', 4650, 'e1c8a5341a350885510d652a3a303beabf3a76ef745af6c6b4c3f0d815ccfb5c'],
      ['tokenizer.json', 9117473, '2320ebaed2032c36f5c539cb8531d0642a10024e164f1d81ebbe163b259e3ba5'],
      ['onnx/model_q4.onnx', 389110, '4a41218d088c2e31fd6a3953d838d08536a27e98cf987796104a9511f9d9a671'],
      ['onnx/model_q4.onnx_data', 398813184, '5dee6d2aecd2657464eb80e833ce79593a94430c3abca3d0c1f5424f0713e59e'],
    ],
  },
  granite: {
    label: 'IBM Granite Multilingual R2 311M',
    repository: 'onnx-community/granite-embedding-311m-multilingual-r2-ONNX',
    revision: '8f039f21d4181327268271bea4b11ddcc7eef88d',
    dtype: 'q8',
    dimensions: 768,
    output: 'last_hidden_state',
    queryPrefix: '',
    floor: 0.5324,
    spread: 0.09,
    files: [
      ['config.json', 1190, 'f0a7f93beca7d6ba8728759b9ad5defa80b3e6a4a289a111aec99e1567f2bb18'],
      ['tokenizer_config.json', 1155500, '7947bdf0378520e69ca412b8c4dacd1cffa8aef099f851fdd5c65aa27c6b36a0'],
      ['tokenizer.json', 33384821, '0087c868b33bad550a78a08d19798cfd7f713cde4f020803b8f51f405503e15f'],
      ['onnx/model_quantized.onnx', 312556945, '54d33d10f865516eda6770d7b0bbf5eaece861058907da0ad095c62e52958c3d'],
    ],
  },
} as const satisfies Record<ModelId, Profile>

export function downloadBytes(model: ModelId) {
  return memoryModels[model].files.reduce((sum, file) => sum + file[1], 0)
}
