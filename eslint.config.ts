import js from '@eslint/js'
import betterTailwind from 'eslint-plugin-better-tailwindcss'
import reactHooks from 'eslint-plugin-react-hooks'
import unusedImports from 'eslint-plugin-unused-imports'
import { defineConfig } from 'eslint/config'
import { fileURLToPath } from 'node:url'
import tseslint from 'typescript-eslint'

export const baseConfig = defineConfig(
  {
    ignores: [
      'scripts/misc',
      '.data*',
      '.next',
      'vitest.config.cjs',
      'node_modules',
      'dist',
      'build',
      'packages/client/dist',
      'tests/browser/dist',
      'test-results',
      'packages/client/src/tests',
      'packages/convex/src/_generated',
      'packages/client/public/assets',
      'packages/client/public/code-examples',
      'tmp',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      'unused-imports': unusedImports,
    },

    rules: {
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'error',
        {
          vars: 'all',
          varsIgnorePattern: '^_',
          args: 'after-used',
          argsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        {
          prefer: 'type-imports',
          fixStyle: 'inline-type-imports',
        },
      ],
    },
  },
  {
    files: [
      'packages/client/src/**/*.{js,jsx,ts,tsx}',
      'tests/**/*.{js,jsx,ts,tsx}',
    ],
    plugins: {
      'better-tailwindcss': betterTailwind,
    },
    rules: {
      'better-tailwindcss/no-duplicate-classes': 'error',
      'better-tailwindcss/no-conflicting-classes': 'error',
    },
    settings: {
      'better-tailwindcss': {
        entryPoint: fileURLToPath(
          new URL('./packages/client/src/globals.css', import.meta.url),
        ),
      },
    },
  },
)

export default defineConfig(
  baseConfig,
  {
    plugins: {
      // The plugin's nested presets do not match ESLint's Plugin type.
      'react-hooks': { meta: reactHooks.meta, rules: reactHooks.rules },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // These files suppress compiler diagnostics that only run under bun lint.
    files: [
      'packages/client/src/components/ui/file-picker.tsx',
      'packages/client/src/hooks/chat/composer-placeholder.ts',
    ],
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
)
