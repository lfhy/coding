import { defineConfig } from 'vitest/config'

export default defineConfig({
  cacheDir: 'packages/acp/acp-profile/.vite',
  test: {
    include: ['packages/acp/acp-profile/tests/**/*.spec.ts'],
    pool: 'forks',
  },
})
