import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const styles = readFileSync(fileURLToPath(new URL('../src/client/ModelSelect.module.css', import.meta.url)), 'utf8')

describe('推理等级星点样式', () => {
  it.each(['-webkit-slider-thumb', '-moz-range-thumb'])('%s 的描边包含在原有圆钮尺寸内', (pseudo) => {
    const thumb = styles.split(`.slider::${pseudo} {`)[1]?.split('}')[0]
    expect(thumb).toContain('box-sizing: border-box')
    expect(thumb).toContain('border: 1px solid var(--dsw-specific-reasoning-thumb-border)')
  })

  it('星点限制在填充区域内，不拦截拖动，且只在允许动效时流动和闪烁', () => {
    expect(styles).toMatch(/\.sliderFill\s*\{[^}]*overflow:\s*hidden/u)
    expect(styles).toMatch(/\.sliderFill::before,[^{]*\.sliderFill::after\s*\{[^}]*pointer-events:\s*none/u)
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion: no-preference\)\s*\{[^}]*dsh-reasoning-stars-drift[^}]*dsh-reasoning-stars-twinkle/u,
    )
    expect(styles).toMatch(/@keyframes dsh-reasoning-stars-drift\s*\{[^}]*transform:\s*translateX/u)
    expect(styles).toMatch(/@keyframes dsh-reasoning-stars-twinkle\s*\{[^}]*opacity:/u)
  })

  it('末档标记不拦截滑块上的指针，触摸时保留纵向滚动', () => {
    expect(styles).toMatch(/\.sliderRow \[data-continuous-stop\]\s*\{[^}]*pointer-events:\s*none/u)
    expect(styles).toMatch(/\.slider\s*\{[^}]*touch-action:\s*pan-y/u)
  })
})
