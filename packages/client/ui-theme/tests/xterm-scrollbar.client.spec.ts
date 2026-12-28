/** 终端滚动条样式：jsdom 环境拿不到 xterm.js 画面，只能对 CSS 文本断言规则形状。 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/styles/xterm.css', import.meta.url)), 'utf8')
/** 声明文本：注释会提到这些属性名，不能当成规则参与匹配。 */
const declarationText = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

describe('xterm.css terminal scrollbar', () => {
  it('xterm 6 的模拟滚动条在空闲时隐藏，显示时只裁剪滑块', () => {
    expect(declarationText).toMatch(/\.scrollbar\.invisible\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none/u)
    expect(declarationText).toMatch(/\.scrollbar\.vertical > \.slider\s*\{[^}]*clip-path:\s*inset/u)
    expect(declarationText).toMatch(/\.scrollbar\.visible\s*\{[^}]*opacity:\s*1/u)
  })

  it('uses a thin bar and keeps the resting thumb transparent until hover', () => {
    expect(declarationText).toMatch(/\.xterm \.xterm-viewport::-webkit-scrollbar\s*\{[^}]*width:\s*4px/u)
    expect(declarationText).toMatch(/\.xterm \.xterm-viewport::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*transparent/u)
    expect(declarationText).toMatch(/\.xterm:hover \.xterm-viewport::-webkit-scrollbar-thumb[^{]*\{[^}]*--dsh-scrollbar-thumb/u)
  })

  it('keeps the standard-property fallback out of the pseudo-element path', () => {
    // Chromium 一旦收到 scrollbar-width/scrollbar-color 就丢弃同一元素的全部
    // ::-webkit-scrollbar 规则，透明态与悬停态都会失效，因此标准属性只出现在
    // 不认识伪元素的引擎分支里。
    const gated = /@supports not selector\(::-webkit-scrollbar\)\s*\{([\s\S]*)$/u.exec(declarationText)
    expect(gated).not.toBeNull()
    expect(declarationText.slice(0, gated!.index)).not.toMatch(/scrollbar-width|scrollbar-color/u)
    expect(gated![1]).toMatch(/scrollbar-width:\s*thin/u)
  })
})
