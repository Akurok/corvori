import { defineConfig, mergeConfig } from 'vite'

import client from '../../packages/client/vite.config.ts'

export default mergeConfig(
  client,
  defineConfig({
    root: import.meta.dirname,
    define: { 'import.meta.env.VITE_DOCUMENTS': JSON.stringify('true') },
    publicDir: new URL('../../packages/client/public', import.meta.url)
      .pathname,
    build: { outDir: 'dist' },
  }),
)
