// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import * as primitives from 'coding-client-ui-primitives'
import {
  IconApiOutline14, IconArchiveOutline20, IconFolderClose16, IconGoalOutline16, IconSendOutline16,
} from 'coding-client-ui-primitives'

afterEach(cleanup)

// 图标组件共用 IconProps；入口也导出其他组件，应先按名称筛出图标再断言类型。
const icons = Object.fromEntries(
  Object.entries(primitives).filter(([name]) => /^Icon[A-Z]/.test(name)),
) as Record<string, (p: primitives.IconProps) => React.JSX.Element>
const iconNames = Object.keys(icons)

describe('ic_ds_ icon set', () => {
  it('保留原有 73 个图标并导出工作台与官方插件需要的 10 个具名图标', () => {
    const workbench = [
      'IconBrowserTab', 'IconChevronLeftOutlineRegular', 'IconChevronRightOutlineRegular', 'IconRefreshOutlineRegular',
      'IconRightUpOutlineRegular', 'IconLinkOutlineRegular', 'IconGlobeOutlineRegular', 'IconApiOutlineRegular',
      'IconCloseOutlineRegular', 'IconPlusOutlineRegular',
    ]
    expect(iconNames).toEqual(expect.arrayContaining(workbench))
    expect(iconNames.filter(name => !workbench.includes(name))).toHaveLength(73)
  })

  it.each(iconNames)('%s renders an svg with currentColor fills and no hardcoded palette', (name) => {
    const Icon = icons[name]!
    const { container } = render(<Icon />)
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    const markup = container.innerHTML
    expect(markup).not.toMatch(/#[0-9a-fA-F]{3,8}"/)
    expect(markup).toContain('currentColor')
  })

  it('size and className props land on the root svg', () => {
    const { container } = render(<IconSendOutline16 size={20} className="x" />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('width')).toBe('20')
    expect(svg.getAttribute('height')).toBe('20')
    expect(svg.classList.contains('x')).toBe(true)
  })

  it('each glyph defaults to its own drawn size, not one set-wide default', () => {
    const api = render(<IconApiOutline14 />)
    expect(api.container.querySelector('svg')!.getAttribute('width')).toBe('14')
    const folder = render(<IconFolderClose16 />)
    expect(folder.container.querySelector('svg')!.getAttribute('width')).toBe('16')
    const archive = render(<IconArchiveOutline20 />)
    expect(archive.container.querySelector('svg')!.getAttribute('width')).toBe('20')
  })

  it('renders reusable goal glyphs without document-global ids', () => {
    const { container } = render(<><IconGoalOutline16 /><IconGoalOutline16 /></>)
    expect(container.querySelector('[id]')).toBeNull()
    expect(container.querySelector('[clip-path]')).toBeNull()
  })
})

describe('BrandMark', () => {
  it('renders the Coding image at a square requested size', () => {
    const { container } = render(<primitives.BrandMark size={34} className="brand" />)
    const image = container.querySelector('img')!
    expect(image.getAttribute('src')).toBe('/favicon.png')
    expect(image.getAttribute('width')).toBe('34')
    expect(image.getAttribute('height')).toBe('34')
    expect(image.getAttribute('class')).toBe('brand')
  })
})

describe('BrandWordmark', () => {
  it('renders the Coding name artwork at a stable geometry', () => {
    const view = render(<primitives.BrandWordmark />)
    const svg = view.container.querySelector('svg')!
    expect(svg.getAttribute('width')).toBe('74')
    expect(svg.getAttribute('viewBox')).toBe('0 0 74 24')
    expect(view.getByText('Coding')).toBeTruthy()
  })
})
