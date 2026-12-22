import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { join } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  root: join(import.meta.dirname, 'src'),
  base: './',
  envDir: false,
  plugins: [tailwindcss(), react()],
  resolve: { tsconfigPaths: true },
})
