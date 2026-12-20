/** 在干净目录运行真实 Vite 资源构建，避免旧 dist 掩盖编辑器或语言包漏发。 */
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { expect, it } from 'vitest'

it('Web 和桌面共用的静态目录带有可离线启动的 draw.io 编辑器、形状库和双语资源', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'coding-drawio-'))
  try {
    await writeFile(join(root, 'index.html'), '<title>Coding</title>')
    await build({
      root, logLevel: 'silent',
      configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
      publicDir: fileURLToPath(new URL('../public', import.meta.url)),
    })
    const path = (name: string) => join(root, 'dist', 'drawio', name)
    const html = await readFile(path('index.html'), 'utf8')
    expect(html).toContain('js/bootstrap.js')
    expect(html).toContain('js/main.js')
    expect(html).toContain("script-src 'self'")
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//u)
    for (const name of [
      'js/bootstrap.js', 'js/main.js', 'js/app.min.js', 'js/PreConfig.js', 'js/PostConfig.js',
      'js/shapes-14-6-5.min.js', 'js/stencils.min.js', 'js/extensions.min.js', 'resources/dia.txt',
      'resources/dia_zh.txt', 'styles/grapheditor.css', 'styles/high-contrast.css', 'mxgraph/css/common.css',
      'img/LICENSE', 'stencils/LICENSE', 'LICENSE.txt', 'UPSTREAM.txt',
    ]) expect((await stat(path(name))).size, name).toBeGreaterThan(0)
    const app = await readFile(path('js/app.min.js'), 'utf8')
    expect(app).toContain('installMessageHandler')
    expect(app).toContain('autosave')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
