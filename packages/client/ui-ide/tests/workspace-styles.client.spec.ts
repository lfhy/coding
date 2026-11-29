import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/IdeTabs.module.css', import.meta.url)), 'utf8')
const workspaceCss = readFileSync(fileURLToPath(new URL('../src/client/IdeWorkspace.module.css', import.meta.url)), 'utf8')

describe('IDE 标签栏几何', () => {
  it('标签栏占满编辑区宽度，高度单独由纵轴约束', () => {
    expect(css).toMatch(/\.tabs\s*\{[^}]*flex:\s*1 1 auto;[^}]*height:\s*36px/)
    expect(css).not.toMatch(/\.tabs\s*\{[^}]*flex:\s*0 0 36px/)
  })

  it('文件拖拽有可放置提示、复制光标与结束清理入口', () => {
    expect(workspaceCss).toMatch(/\.page\[data-dragging='file'\][^{}]*\{[^}]*cursor:\s*copy/)
    expect(workspaceCss).toMatch(/\.fileDropHint\s*\{[^}]*border:\s*1px dashed var\(--dsw-alias-state-business-primary\)/)
    expect(workspaceCss).toMatch(/\.fileDropHint\s*\{[^}]*pointer-events:\s*none/)
    expect(workspaceCss).toMatch(/\.fileDropHint\[data-side='left'\]\s*\{[^}]*width:\s*50%/)
    expect(workspaceCss).toMatch(/\.fileDropHint\[data-side='top'\]\s*\{[^}]*height:\s*50%/)
  })

  it('文件拖拽提示跟随落点半区，不被 inset 的第四条边拉回左上', () => {
    expect(workspaceCss).toMatch(/\.fileDropHint\s*\{[^}]*inset:\s*0/)
    expect(workspaceCss).toMatch(/\.fileDropHint\[data-side='left'\]\s*\{[^}]*right:\s*auto/)
    expect(workspaceCss).toMatch(/\.fileDropHint\[data-side='right'\]\s*\{[^}]*left:\s*auto/)
    expect(workspaceCss).toMatch(/\.fileDropHint\[data-side='top'\]\s*\{[^}]*bottom:\s*auto/)
    expect(workspaceCss).toMatch(/\.fileDropHint\[data-side='bottom'\]\s*\{[^}]*top:\s*auto/)
  })

  it('嵌套分组树支持左右与上下分隔', () => {
    expect(workspaceCss).toMatch(/\.layoutSplit\[data-orientation='row'\]\s*>\s*\.layoutBranch\s*\+\s*\.layoutBranch\s*\{[^}]*border-left/)
    expect(workspaceCss)
      .toMatch(/\.layoutSplit\[data-orientation='column'\]\s*>\s*\.layoutBranch\s*\+\s*\.layoutBranch\s*\{[^}]*border-top/)
  })
})
