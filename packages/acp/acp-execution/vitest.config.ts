import { defineConfig } from 'vitest/config'

export default defineConfig({
  cacheDir: 'packages/acp/acp-execution/.vite',
  test: {
    include: ['packages/acp/acp-execution/tests/**/*.spec.ts'],
    pool: 'forks',
  },
})
