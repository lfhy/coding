// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import {
  AspectRatioGlyph, Icon, IconCloudOutline16, IconOutfitOutline16, IconPanelLeftOutline16, IconTerminalOutline16,
  IconThinkOutline16, FileTypeIcon,
} from '../src/index.ts'

afterEach(cleanup)

describe('语义图标适配', () => {
  it('官方文件页与标签共用文件夹和按类型区分的文件图标', () => {
    const view = render(<><FileTypeIcon kind="folder" size={16} /><FileTypeIcon path="work.ts" size={16} />
      <FileTypeIcon path="readme.md" size={16} /><Icon name="info" size={12} /></>)
    const icons = [...view.container.querySelectorAll(':scope > svg')]
    expect(icons).toHaveLength(3)
    for (const icon of icons) {
      expect(icon.getAttribute('width')).toBe('16')
      expect(icon.getAttribute('aria-hidden')).toBe('true')
    }
    expect(new Set(icons.map(icon => icon.innerHTML)).size).toBe(3)
    expect(view.container.querySelector<HTMLElement>('.semi-icon')?.style.fontSize).toBe('12px')
  })

  it.each([
    'format-bold', 'format-italic', 'format-heading', 'format-list', 'format-quote', 'format-insert-image', 'format-table',
    'format-underline', 'format-strike', 'format-align-left', 'format-align-center', 'format-align-right', 'format-align-justify',
    'format-font-size', 'format-text-color', 'format-fill-color', 'format-merge',
  ] as const)(
    '%s 用在具有独立可访问名称的格式按钮内', (name) => {
      const view = render(<Icon name={name} size={14} className="format-icon" />)
      const icon = view.container.querySelector<HTMLElement>('.format-icon')!
      expect(icon.style.fontSize).toBe('14px')
      expect(icon.getAttribute('aria-hidden')).toBe('true')
      expect(icon.querySelector('svg')).not.toBeNull()
    },
  )
  it.each(['conversation', 'recent', 'file-mindmap', 'file-flowchart', 'file-word', 'file-excel'] as const)(
    '%s 使用语义图形并继承主题颜色', (name) => {
      const view = render(<Icon name={name} size={14} className="view-icon" />)
      const icon = view.container.querySelector<HTMLElement>('.view-icon')!
      expect(icon.style.fontSize).toBe('14px')
      expect(icon.getAttribute('aria-hidden')).toBe('true')
      expect(icon.querySelector('svg')).not.toBeNull()
      expect(icon.querySelector('img')).toBeNull()
    },
  )

  it('快速模式使用轮廓和实心闪电，颜色继承自按钮', () => {
    const view = render(<><Icon name="model-fast" /><Icon name="model-fast-active" /></>)
    const [off, on] = view.container.querySelectorAll('path')
    expect(off?.getAttribute('d')).not.toBe(on?.getAttribute('d'))
    expect(off?.getAttribute('fill')).toBe('currentColor')
    expect(on?.getAttribute('fill')).toBe('currentColor')
  })

  it('持续模式开关的无穷符号继承按钮颜色，名称由开关提供', () => {
    const view = render(<Icon name="model-infinity" size={18} />)
    const icon = view.container.querySelector('svg')!
    expect(icon.getAttribute('width')).toBe('18')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('path')?.getAttribute('stroke')).toBe('currentColor')
  })

  it('重置为默认使用逆时针箭头，名称由按钮提供', () => {
    const view = render(<Icon name="model-reset" size={14} className="reset" />)
    const icon = view.container.querySelector<HTMLElement>('.reset')!
    expect(icon.style.transform).toBe('scaleX(-1)')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('svg')?.getAttribute('width')).toBe('14')
  })

  it('首页使用线性房屋图形而非品牌图片，继承尺寸和无障碍隐藏状态', () => {
    const view = render(<Icon name="home" size={20} className="home-control" />)
    const icon = view.container.querySelector<HTMLElement>('.home-control')!
    expect(icon.style.fontSize).toBe('20px')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('svg')).not.toBeNull()
    expect(icon.querySelector('img')).toBeNull()
  })

  it('统一传递尺寸、类名和无障碍隐藏状态', () => {
    const view = render(<Icon name="sidebar" size={18} className="panel-control" />)
    const wrapper = view.container.querySelector('.panel-control') as HTMLElement
    expect(wrapper.classList.contains('semi-icon')).toBe(true)
    expect(wrapper.style.fontSize).toBe('18px')
    expect(wrapper.getAttribute('aria-hidden')).toBe('true')
    expect(wrapper.querySelector('svg')).not.toBeNull()
  })

  it('文件侧栏与导航栏共享图形但旋转只由适配层处理', () => {
    const view = render(<><Icon name="sidebar" /><Icon name="files-panel" /></>)
    const [sidebar, files] = view.container.querySelectorAll<HTMLElement>('.semi-icon')
    expect(sidebar?.style.transform).toBe('')
    expect(files?.style.transform).toBe('rotate(180deg)')
    expect(sidebar?.querySelector('path')?.getAttribute('d'))
      .toBe(files?.querySelector('path')?.getAttribute('d'))
  })

  it('底栏使用不同于侧边栏的终端图形', () => {
    const view = render(<><Icon name="sidebar" /><Icon name="bottom-panel" /></>)
    const [sidebar, bottom] = view.container.querySelectorAll<HTMLElement>('.semi-icon')
    expect(bottom?.querySelector('path')?.getAttribute('d'))
      .not.toBe(sidebar?.querySelector('path')?.getAttribute('d'))
  })

  it('文件语义图标渲染文档图形，供列表区分文件与目录', () => {
    const view = render(<Icon name="file" size={14} className="file-row-icon" />)
    const icon = view.container.querySelector<HTMLElement>('.file-row-icon')!
    expect(icon.style.fontSize).toBe('14px')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('svg')).not.toBeNull()
  })

  it('演示文稿语义图标使用独立图形，不与文档图标共用同一轮廓', () => {
    const view = render(<><Icon name="file" className="doc" /><Icon name="file-slides" className="slides" /></>)
    const doc = view.container.querySelector<HTMLElement>('.doc')
    const slides = view.container.querySelector<HTMLElement>('.slides')
    expect(slides?.querySelector('svg')).not.toBeNull()
    expect(slides?.innerHTML).not.toBe(doc?.innerHTML)
  })

  it('笔记语义图标使用文字文档图形，不与普通文档图标共用同一轮廓', () => {
    const view = render(<><Icon name="file" className="doc" /><Icon name="notes" className="notes-row-icon" /></>)
    const doc = view.container.querySelector<HTMLElement>('.doc')
    const notes = view.container.querySelector<HTMLElement>('.notes-row-icon')
    expect(notes?.querySelector('svg')).not.toBeNull()
    expect(notes?.getAttribute('aria-hidden')).toBe('true')
    expect(notes?.innerHTML).not.toBe(doc?.innerHTML)
  })

  it('原有图标迁移后仍保留原尺寸与 SVG 图形', () => {
    const view = render(<IconPanelLeftOutline16 />)
    expect(view.container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 16 16')
    expect(view.container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })

  it.each([
    'browser-back', 'browser-forward', 'browser-reload', 'browser-go', 'browser-external',
    'browser-pointer', 'browser-pointer-hidden', 'browser-download', 'browser-viewport', 'browser-rotate', 'browser-more',
    'browser-tab', 'workbench-chevron', 'workbench-close', 'terminal-tab', 'terminal-new',
    'workbench-tab-close', 'workbench-split', 'workbench-dock',
  ] as const)('工作台 %s 保持官方线宽与主题颜色，尺寸由按钮指定', (name) => {
    const view = render(<Icon name={name} size={15} className="toolbar-glyph" />)
    const svg = view.container.querySelector('svg.toolbar-glyph')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(svg?.getAttribute('width')).toBe('15')
    expect(svg?.getAttribute('stroke-width')).toBe('1')
    expect(svg?.querySelector('[stroke="currentColor"], [fill="currentColor"]')).not.toBeNull()
  })

  it('最大化与还原工作台使用不同方向的图形', () => {
    const view = render(<Icon name="workbench-fullscreen" size={15} />)
    const full = view.container.querySelector('path')?.getAttribute('d')
    expect(full).toBeTruthy()
    view.rerender(<Icon name="workbench-exit-fullscreen" size={15} />)
    expect(view.container.querySelector('path')?.getAttribute('d')).not.toBe(full)
    expect(view.container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('工作台终端菜单使用透明内部的线性图标', () => {
    const view = render(<Icon name="terminal-menu" size={18} className="menu-icon" />)
    const glyph = render(<IconTerminalOutline16 />)
    const icon = view.container.querySelector('svg') as SVGElement
    expect(icon.getAttribute('viewBox')).toBe('0 0 16 16')
    expect(icon.getAttribute('width')).toBe('18')
    expect(icon.classList.contains('menu-icon')).toBe(true)
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('rect')?.getAttribute('stroke')).toBe('currentColor')
    expect(icon.querySelector('path')?.getAttribute('stroke')).toBe('currentColor')
    expect(icon.querySelector('path')?.getAttribute('d'))
      .toBe(glyph.container.querySelector('path')?.getAttribute('d'))
    expect(view.container.querySelector('.semi-icon')).toBeNull()
  })

  it('远端主机语义复用线性云朵图形，与本地终端区分且隐藏于无障碍树', () => {
    const view = render(<Icon name="remote-host" size={18} className="host-icon" />)
    const glyph = render(<IconCloudOutline16 />)
    const icon = view.container.querySelector('svg') as SVGElement
    expect(icon.getAttribute('viewBox')).toBe('0 0 16 16')
    expect(icon.getAttribute('width')).toBe('18')
    expect(icon.classList.contains('host-icon')).toBe(true)
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('path')?.getAttribute('d'))
      .toBe(glyph.container.querySelector('path')?.getAttribute('d'))
    expect(view.container.querySelector('.semi-icon')).toBeNull()
  })

  it('模型能力的视觉与推理语义使用各自图形并向无障碍树隐藏', () => {
    const view = render(<><Icon name="model-vision" size={16} /><Icon name="model-reasoning" size={16} /></>)
    const vision = view.container.querySelector('.semi-icon') as HTMLElement
    const reasoning = view.container.querySelector('svg[viewBox="0 0 16 16"]') as SVGElement
    const original = render(<IconThinkOutline16 />)
    expect(vision.querySelector('svg')).not.toBeNull()
    expect(vision.getAttribute('aria-hidden')).toBe('true')
    expect(reasoning.getAttribute('aria-hidden')).toBe('true')
    expect(reasoning.querySelector('path')?.getAttribute('d'))
      .toBe(original.container.querySelector('path')?.getAttribute('d'))
  })

  it('外部窗口语义使用设计系统的内置图形，按字号缩放并隐藏于无障碍树', () => {
    const view = render(<Icon name="open-window" size={18} className="toolbar-icon" />)
    const wrapper = view.container.querySelector('.toolbar-icon') as HTMLElement
    const svg = wrapper.querySelector('svg') as SVGElement
    // 图形来自图标库的 24px 画布，跟随字号缩放；调用方只给语义和尺寸。
    expect(wrapper.classList.contains('semi-icon')).toBe(true)
    expect(wrapper.style.fontSize).toBe('18px')
    expect(wrapper.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.getAttribute('width')).toBe('1em')
    expect(svg.querySelectorAll('path').length).toBeGreaterThan(0)
  })

  it('页面指针开关用睁眼与闭眼两个语义区分可见性', () => {
    const view = render(<><Icon name="pointer-shown" /><Icon name="pointer-hidden" size={18} /></>)
    const [shown, hidden] = view.container.querySelectorAll<HTMLElement>('.semi-icon')
    // 两个状态必须是不同图形，否则用户看不出指针到底开着还是关着。
    const path = (node: HTMLElement | undefined): string => node?.querySelector('path')?.getAttribute('d') ?? ''
    expect(path(shown)).not.toBe('')
    expect(path(hidden)).not.toBe(path(shown))
    expect(hidden?.style.fontSize).toBe('18px')
    expect(shown?.getAttribute('aria-hidden')).toBe('true')
    expect(hidden?.getAttribute('aria-hidden')).toBe('true')
  })

  it('撤销与重做使用相向的回转箭头并传递默认/指定尺寸和类名', () => {
    const view = render(<><Icon name="undo" /><Icon name="redo" size={18} className="history-icon" /></>)
    const [undo, redo] = view.container.querySelectorAll<HTMLElement>('.semi-icon')
    expect(undo?.style.fontSize).toBe('16px')
    expect(redo?.style.fontSize).toBe('18px')
    expect(redo?.classList.contains('history-icon')).toBe(true)
    expect(undo?.getAttribute('aria-hidden')).toBe('true')
    expect(redo?.getAttribute('aria-hidden')).toBe('true')
    const undoSvg = undo?.querySelector('svg')
    const redoSvg = redo?.querySelector('svg')
    expect(undoSvg?.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(redoSvg?.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(undoSvg?.querySelector('path')?.getAttribute('fill')).toBe('currentColor')
    expect(redoSvg?.querySelector('path')?.getAttribute('fill')).toBe('currentColor')
    expect(undoSvg?.querySelector('path')?.getAttribute('d')).not.toBe(redoSvg?.querySelector('path')?.getAttribute('d'))
  })

  it('拖拽手柄使用六点图形并传递尺寸、类名及无障碍隐藏状态', () => {
    const view = render(<><Icon name="drag-handle" /><Icon name="drag-handle" size={18} className="drag-grip" /></>)
    const [defaultHandle, customHandle] = view.container.querySelectorAll<HTMLElement>('.semi-icon')
    expect(defaultHandle?.style.fontSize).toBe('16px')
    expect(customHandle?.style.fontSize).toBe('18px')
    expect(customHandle?.classList.contains('drag-grip')).toBe(true)
    expect(customHandle?.getAttribute('aria-hidden')).toBe('true')
    const svg = customHandle?.querySelector('svg')
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg?.querySelectorAll('path')).toHaveLength(6)
    expect(Array.from(svg?.querySelectorAll('path') ?? [], path => path.getAttribute('fill')))
      .toEqual(Array(6).fill('currentColor'))
  })

  it('PPT 品牌标按语义绘制原始双色图形并透传尺寸和类名', () => {
    const defaults = render(<Icon name="ppt-workbench" />)
    const defaultIcon = defaults.container.querySelector('svg') as SVGElement
    expect(defaultIcon.getAttribute('width')).toBe('16')
    expect(defaultIcon.getAttribute('height')).toBe('16')
    expect(defaultIcon.getAttribute('viewBox')).toBe('0 0 36 36')
    expect(defaultIcon.getAttribute('aria-hidden')).toBe('true')

    const view = render(<Icon name="ppt-workbench" size={20} className="ppt-brand" />)
    const icon = view.container.querySelector('svg.ppt-brand') as SVGElement
    expect(icon.getAttribute('width')).toBe('20')
    expect(icon.getAttribute('height')).toBe('20')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('g')?.getAttribute('transform')).toBe('translate(18 18) scale(1.3) translate(-18 -18)')
    const rects = Array.from(icon.querySelectorAll('rect'))
    expect(rects.map(rect => [rect.getAttribute('x'), rect.getAttribute('y'), rect.getAttribute('width'), rect.getAttribute('height')]))
      .toEqual([['13.5', '8', '14', '11'], ['8', '13.5', '17', '13'], ['11.5', '17', '10', '2'], ['11.5', '21', '6.5', '2']])
    expect(rects.slice(2).map(rect => rect.getAttribute('fill'))).toEqual(['#FFFFFF', '#FFFFFF'])
    expect(rects[3]?.getAttribute('fill-opacity')).toBe('0.85')
    expect(Array.from(icon.querySelectorAll('linearGradient'), gradient =>
      Array.from(gradient.querySelectorAll('stop'), stop => stop.getAttribute('stop-color'))))
      .toEqual([['#FF9E66', '#FA541C'], ['#69B9FF', '#324DE2']])
  })

  it('PPT 品牌标的每个实例独占渐变且填充引用正确实例', () => {
    const view = render(<><Icon name="ppt-workbench" /><Icon name="ppt-workbench" /></>)
    const icons = Array.from(view.container.querySelectorAll('svg'))
    const ids = icons.map(icon => Array.from(icon.querySelectorAll('linearGradient'), gradient => gradient.id))
    expect(new Set(ids.flat()).size).toBe(4)
    icons.forEach((icon, index) => {
      const fills = Array.from(icon.querySelectorAll('rect'), rect => rect.getAttribute('fill'))
      expect(fills.slice(0, 2)).toEqual(ids[index]?.map(id => `url(#${id})`))
    })
  })

  it('比例轮廓按宽高比绘制，自动选项使用虚线方形', () => {
    const view = render(<AspectRatioGlyph ratio="16:9" className="ratio-glyph" />)
    const glyph = view.container.querySelector('svg.ratio-glyph') as SVGElement
    const rect = glyph.querySelector('rect') as SVGRectElement
    expect(Number(rect.getAttribute('width'))).toBeGreaterThan(Number(rect.getAttribute('height')))
    expect(rect.getAttribute('stroke-dasharray')).toBeNull()
    const automatic = render(<AspectRatioGlyph ratio="1:1" auto />)
    expect(automatic.container.querySelector('rect')?.getAttribute('stroke-dasharray')).toBe('2 2')
  })

  it('主题外观使用衣装轮廓，区别于设置的滑杆图标', () => {
    const view = render(<IconOutfitOutline16 size={18} className="appearance-entry" />)
    const svg = view.container.querySelector('.appearance-entry')
    expect(svg?.getAttribute('width')).toBe('18')
    expect(svg?.querySelector('path')?.getAttribute('stroke')).toBe('currentColor')
  })
})
