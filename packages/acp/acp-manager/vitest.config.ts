import { defineConfig } from 'vitest/config'

export default defineConfig({
  cacheDir: 'packages/acp/acp-manager/.vite',
  test: { include: ['packages/acp/acp-manager/tests/**/*.spec.ts'], pool: 'forks' },
})
